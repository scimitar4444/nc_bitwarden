"""Disposable native enrollment proof, synthetic accounts/keys only."""
from pathlib import Path
import base64
import hashlib
import hmac
import json
import os
import shutil
import struct
import subprocess
import tempfile
import time
import urllib.parse
import uuid
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from enrollment_broker import Broker, EnrollmentError
from enrollment_runtime import Native, Origins

RUN = uuid.uuid4().hex[:8]
PG, VW, NET = ['warden-enrollment-'+RUN+x for x in ['-pg', '-vw', '-net']]
SOURCE_PERSON, SOURCE_OWNER, SOURCE_GROUP = [str(uuid.uuid4()) for _ in range(3)]
PREFIX = 'https://identity.example.invalid/fixture//'
HASH = 'synthetic-master-password-hash-only'
checks, resources = [], []
root = Path(tempfile.mkdtemp(prefix='warden-enrollment-fixture-', dir='/tmp'))


def command(args, **kwargs):
    return subprocess.check_output(args, text=True, **kwargs).strip()


def sql(query):
    return command(['docker', 'exec', '-i', PG, 'psql', '-X', '-v', 'ON_ERROR_STOP=1',
                    '-U', 'enrollmenttest', '-d', 'enrollmenttest', '-At', '-c', query])


def api(method, path, token=None, data=None, form=False, expected=(200,)):
    args = ['docker', 'exec', '-i', VW, 'curl', '-sS', '--max-time', '20', '-X', method,
            '-H', 'Accept: application/json', '-H', 'Bitwarden-Client-Version: 2026.7.0', '-H', 'Device-Type: 10']
    if token: args += ['-H', 'Authorization: Bearer '+token]
    body = None
    if data is not None:
        content = 'application/x-www-form-urlencoded' if form else 'application/json'
        body = (urllib.parse.urlencode(data) if form else json.dumps(data)).encode()
        args += ['-H', 'Content-Type: '+content, '--data-binary', '@-']
    result = subprocess.run(args+['-w', '\n%{http_code}', 'http://127.0.0.1:80'+path],
                            input=body, capture_output=True, timeout=25)
    assert result.returncode == 0, 'Isolated API transport failed'
    raw, status = result.stdout.rsplit(b'\n', 1); status = int(status)
    if status not in expected:
        if b'2FA is required' in raw: raise EnrollmentError('NATIVE_TWO_FACTOR_REQUIRED')
        raise AssertionError((method, path, status, raw[:160]))
    try: return json.loads(raw) if raw else None
    except json.JSONDecodeError: raise AssertionError((path, status, raw[:160])) from None


def register(name):
    private = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public = base64.b64encode(private.public_key().public_bytes(
        serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)).decode()
    email = name+'@example.invalid'
    verification = api('POST', '/identity/accounts/register/send-verification-email', data={'email': email, 'name': name})
    api('POST', '/identity/accounts/register/finish', data={'email': email, 'emailVerificationToken': verification,
        'masterPasswordHash': HASH, 'userSymmetricKey': 'synthetic-encrypted-user-key', 'kdf': 0,
        'kdfIterations': 600000, 'keys': {'publicKey': public, 'encryptedPrivateKey': 'synthetic-encrypted-private-key'}})
    token = api('POST', '/identity/connect/token', data={'grant_type': 'password', 'client_id': 'web',
        'username': email, 'password': HASH, 'scope': 'api offline_access', 'deviceType': '10',
        'deviceIdentifier': str(uuid.uuid4()), 'deviceName': 'Isolated enrollment proof'}, form=True)['access_token']
    return api('GET', '/api/accounts/profile', token=token)['id'], token, private


try:
    for name in [PG, VW]: assert subprocess.run(['docker', 'inspect', name], capture_output=True).returncode != 0
    command(['docker', 'network', 'create', '--internal', NET]); resources.append(('network', NET))
    command(['docker', 'run', '-d', '--name', PG, '--network', NET, '--memory', '384m', '--cpus', '.5',
        '-e', 'POSTGRES_USER=enrollmenttest', '-e', 'POSTGRES_DB=enrollmenttest',
        '-e', 'POSTGRES_PASSWORD=synthetic-fixture-only', 'postgres:16.14-bookworm'])
    resources.append(('container', PG))
    for _ in range(100):
        if subprocess.run(['docker', 'exec', PG, 'pg_isready', '-U', 'enrollmenttest'], capture_output=True).returncode == 0: break
        time.sleep(.2)
    else: raise AssertionError('Isolated PostgreSQL unavailable')
    data_dir = root/'data'; data_dir.mkdir()
    command(['docker', 'run', '-d', '--name', VW, '--network', NET, '--memory', '256m', '--cpus', '.5',
        '-v', str(data_dir)+':/data', '-e', 'DATA_FOLDER=/data', '-e', 'I_REALLY_WANT_VOLATILE_STORAGE=true',
        '-e', 'DATABASE_URL=postgresql://enrollmenttest:synthetic-fixture-only@'+PG+':5432/enrollmenttest',
        '-e', 'DOMAIN=http://fixture.example.invalid', '-e', 'WEB_VAULT_ENABLED=false',
        '-e', 'SIGNUPS_ALLOWED=true', '-e', 'ORG_GROUPS_ENABLED=true', '-e', 'ROCKET_PORT=80',
        '-e', 'LOGIN_RATELIMIT_MAX_BURST=300',
        'sha256:d6aba67adca876b3a924f76a4e806ccb767352b605d966002dae4b535c7819c8'])
    resources.append(('container', VW))
    for _ in range(200):
        if subprocess.run(['docker', 'exec', VW, 'curl', '-fsS', '--max-time', '1', 'http://127.0.0.1:80/alive'], capture_output=True).returncode == 0: break
        time.sleep(.2)
    else: raise AssertionError('Isolated Vaultwarden unavailable')
    assert sql('SELECT current_database()') == 'enrollmenttest'
    owner, owner_token, _ = register('fixture-owner')
    person, person_token, person_private = register('fixture-person')
    org = api('POST', '/api/organizations', token=owner_token, data={'name': 'Synthetic enrollment proof',
        'billingEmail': 'fixture-owner@example.invalid', 'collectionName': 'opaque-house',
        'key': 'synthetic-owner-key', 'planType': 0})['id']
    house = api('GET', '/api/organizations/'+org+'/collections', token=owner_token)['data'][0]['id']
    other = api('POST', '/api/organizations/'+org+'/collections', token=owner_token,
        data={'name': 'opaque-outside', 'groups': [], 'users': []})['id']
    gid, api_secret = str(uuid.uuid4()), str(uuid.uuid4())
    sql(f"""INSERT INTO groups(uuid,organizations_uuid,name,access_all,external_id,creation_date,revision_date)
        VALUES ('{gid}','{org}','ORG_ML_H016',false,'{SOURCE_GROUP}',now(),now());
        INSERT INTO collections_groups(collections_uuid,groups_uuid,read_only,hide_passwords,manage)
        VALUES ('{house}','{gid}',false,false,true);
        INSERT INTO organization_api_key(uuid,org_uuid,atype,api_key,revision_date)
        VALUES ('{uuid.uuid4()}','{org}',0,'{api_secret}',now());
        INSERT INTO sso_users(user_uuid,identifier) VALUES ('{person}','{PREFIX+SOURCE_PERSON}'),('{owner}','{PREFIX+SOURCE_OWNER}');
        INSERT INTO org_policies(uuid,org_uuid,atype,enabled,data,revision_date)
        VALUES ('{uuid.uuid4()}','{org}',0,true,'{{}}',now());""")
    import_token = api('POST', '/identity/connect/token', data={'grant_type': 'client_credentials',
        'scope': 'api.organization', 'client_id': 'organization.'+org, 'client_secret': api_secret}, form=True)['access_token']
    class Sync:
        run_psql = staticmethod(sql)
        @staticmethod
        def apply_import(org_id, payload):
            assert org_id == org
            api('POST', '/api/public/organization/import', token=import_token, data=payload)
    class TestNative(Native):
        def api(self, method, path, token, data=None): return api(method, path, token, data)
        def import_existing_person(self, org_id, email, subject):
            super().import_existing_person(org_id, email, subject)
            # Test SMTP is off. Put the synthetic member in the Invited state
            # that production SMTP creates, to exercise actual signed acceptance.
            sql(f"UPDATE users_organizations SET status=0 WHERE user_uuid='{person}' AND org_uuid='{org}'")
        def sync_groups(self):
            api('POST', '/api/public/organization/import', token=import_token, data={
                'members': [], 'overwriteExisting': False, 'groups': [
                    {'name': 'ORG_ML_H016', 'externalId': SOURCE_GROUP, 'memberExternalIds': [SOURCE_PERSON]}]})
    class Directory:
        allowed = True
        def current(self, subject):
            assert subject in [SOURCE_PERSON, SOURCE_OWNER]
            email = 'fixture-person@example.invalid' if subject == SOURCE_PERSON else 'fixture-owner@example.invalid'
            return {'applicationAccessAllowed': self.allowed, 'users': [{'uuid': subject, 'is_active': True,
                'email': email, 'name': 'Synthetic person', 'groups': [SOURCE_GROUP],
                'attributes': {'iam_account_kind': 'person', 'iam_directory_class': 'person'}}]}
    policy = {'version': 1, 'enabled': True, 'organizationId': org, 'issuerIdentifierPrefix': PREFIX,
        'providerApiUrl': 'http://fixture.example.invalid/api', 'providerOrigin': 'http://fixture.example.invalid',
        'confirmationMode': 'unlocked-owner-client', 'organizationKeyEscrow': False, 'maxBatch': 10,
        'serverInviteSigningKey': str(data_dir/'rsa_key.pem'), 'nativeConfiguration': str(data_dir/'config.json'),
        'emailTwoFactorFallbackDefault': False}
    native, directory = TestNative(Sync(), policy), Directory()
    broker = Broker(policy, native, directory, Origins(root/'origins.json'))
    def run(op, token=person_token, **extra):
        return broker.handle({'operation': op, 'accessToken': token, 'providerApiUrl': policy['providerApiUrl'], **extra})
    before_acl = sql('SELECT md5(string_agg(row_to_json(t)::text,\',\' ORDER BY collections_uuid,groups_uuid)) FROM collections_groups t')
    assert run('ensure')['state'] == 'security_setup_required'
    assert sql(f"SELECT count(*) FROM users_organizations WHERE user_uuid='{person}'") == '0'
    checks.append('native 2FA requirement blocks enrollment without inviting or weakening policy')
    auth = api('POST', '/api/two-factor/get-authenticator', token=person_token, data={'masterPasswordHash': HASH})
    secret = auth['authenticator']['key']; digest = hmac.new(base64.b32decode(secret), struct.pack('>Q', int(time.time())//30), hashlib.sha1).digest()
    offset = digest[-1]&15; totp = str((int.from_bytes(digest[offset:offset+4], 'big')&0x7fffffff)%1000000).zfill(6)
    api('POST', '/api/two-factor/authenticator', token=person_token, data={'key': secret, 'token': totp,
        'userVerificationToken': auth['userVerificationToken']})
    checks.append('synthetic user enables authenticator through the unchanged native API')
    recovery = api('POST', '/api/two-factor/get-recover', token=person_token, data={'masterPasswordHash': HASH})
    assert isinstance(recovery['code'], str) and len(recovery['code']) == 32
    checks.append('native recovery code is available only through the authenticated protected action')
    assert run('ensure')['state'] == 'pending_confirmation'
    checks.append('actual native import and signed self-acceptance produce an ordinary Accepted member')
    assert run('ensure')['state'] == 'pending_confirmation'
    assert sql(f"SELECT count(*) FROM users_organizations WHERE user_uuid='{person}'") == '1'
    checks.append('repeated self-enrollment does not create another membership')
    try: run('queue'); raise AssertionError('Ordinary user read owner queue')
    except EnrollmentError as e: assert e.status == 403
    checks.append('native-authenticated ordinary member cannot use administrator confirmation queue')
    candidate = run('queue', owner_token)['members'][0]
    organization_key = os.urandom(64)
    public = serialization.load_der_public_key(base64.b64decode(candidate['publicKey']))
    wrapped = '4.'+base64.b64encode(public.encrypt(organization_key, padding.OAEP(
        mgf=padding.MGF1(hashes.SHA1()), algorithm=hashes.SHA1(), label=None))).decode()
    confirmation = {k: candidate[k] for k in ['membershipId', 'accountId', 'subject', 'publicKeyFingerprint']}
    confirmation['key'] = wrapped
    directory.allowed = False
    try: run('confirm', owner_token, confirmations=[confirmation]); raise AssertionError('Revoked app access accepted')
    except EnrollmentError as e: assert e.status == 403
    directory.allowed = True
    checks.append('withdrawn current application access prevents key handover')
    assert run('confirm', owner_token, confirmations=[confirmation])['confirmed'] == [candidate['membershipId']]
    profile = api('GET', '/api/accounts/profile', token=person_token)
    received = next(o for o in profile['organizations'] if o['id'] == org)['key']
    unwrapped = person_private.decrypt(base64.b64decode(received[2:]), padding.OAEP(
        mgf=padding.MGF1(hashes.SHA1()), algorithm=hashes.SHA1(), label=None))
    assert unwrapped == organization_key
    checks.append('actual native confirmation stores only the recipient-encrypted key; target can unwrap it')
    visible = {c['id'] for c in api('GET', '/api/sync', token=person_token)['collections']}
    assert house in visible and other not in visible
    assert sql(f"SELECT atype::text||':'||access_all::text||':'||status::text FROM users_organizations WHERE user_uuid='{person}'") == '2:false:2'
    assert before_acl == sql('SELECT md5(string_agg(row_to_json(t)::text,\',\' ORDER BY collections_uuid,groups_uuid)) FROM collections_groups t')
    checks.append('confirmed user sees the assigned house only; roles and collection ACLs are preserved')
    assert run('ensure')['state'] == 'enrolled' and run('queue', owner_token)['members'] == []
    checks.append('completed enrollment opens the normal vault path and leaves no pending confirmation')
    print(json.dumps({'passed': len(checks), 'checks': checks, 'syntheticDataOnly': True,
                      'productionDataOrSigningKeysUsed': False, 'smtpDeliveryTested': False}))
finally:
    for kind, name in reversed(resources):
        args = ['docker', 'rm', '-f', '-v', name] if kind == 'container' else ['docker', 'network', 'rm', name]
        subprocess.run(args, capture_output=True)
    shutil.rmtree(root)
