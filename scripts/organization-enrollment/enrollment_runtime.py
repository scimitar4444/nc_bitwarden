"""Server-only adapters. No vault key or owner credential is persisted here."""
from pathlib import Path
import base64
import datetime as dt
import hashlib
import importlib.machinery
import importlib.util
import json
import os
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from enrollment_broker import EnrollmentError, verified_application_access
from enrollment_policy import uid


def load_sync(path='/usr/local/sbin/vaultwarden-authentik-group-sync'):
    spec = importlib.util.spec_from_file_location('existing_warden_sync', path,
        loader=importlib.machinery.SourceFileLoader('existing_warden_sync', path))
    module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    return module


class Origins:
    def __init__(self, file):
        self.file = Path(file)
        assert not self.file.is_symlink() and not self.file.parent.is_symlink()
        self.values = json.loads(self.file.read_text()) if self.file.exists() else {}
    def get(self, member): return self.values.get(member)
    def all(self): return {k: v for k, v in self.values.items() if v.get('state') != 'confirmed'}
    def complete(self, member):
        value = dict(self.values[member]); value['state'] = 'confirmed'
        value['confirmedAtUtc'] = dt.datetime.now(dt.timezone.utc).isoformat()
        self.remember(member, value)
    def remember(self, member, value):
        self.values[uid(member)] = value
        self.file.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=self.file.parent, prefix='.enrollment-origin-', delete=False) as f:
            p = Path(f.name)
            try:
                os.fchmod(f.fileno(), 0o600)
                f.write(json.dumps(self.values, sort_keys=True).encode()); f.flush(); os.fsync(f.fileno())
                os.replace(p, self.file)
            finally:
                if p.exists(): p.unlink()




class Directory:
    def __init__(self, sync, policy): self.sync, self.policy = sync, policy
    def current(self, subject):
        subject = uid(subject)
        token = self.sync.AUTHENTIK_TOKEN_FILE.read_text().strip()
        users = self.sync.get_paginated('/api/v3/core/users/', token, {'uuid': subject})
        if len(users) != 1 or uid(users[0]['uuid']) != subject:
            raise EnrollmentError('SOURCE_IDENTITY_UNVERIFIED', 403)
        user = users[0]
        same_email = self.sync.get_paginated('/api/v3/core/users/', token,
                          {'email': user['email'], 'is_active': 'true'})
        reader = self.policy['applicationAccessReader']
        if not Path(reader).is_absolute() or not Path(reader).is_file():
            raise EnrollmentError('APPLICATION_ACCESS_UNVERIFIED', 503)
        result = subprocess.run([reader, '--subject', subject], capture_output=True, text=True, timeout=20)
        if result.returncode or result.stderr.strip():
            raise EnrollmentError('APPLICATION_ACCESS_UNVERIFIED', 503)
        allowed = verified_application_access(json.loads(result.stdout), subject)
        result = {'users': [user]+[u for u in same_email if uid(u['uuid']) != subject],
                  'applicationAccessAllowed': allowed}
        return result


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl): return None


class Native:
    def __init__(self, sync, policy): self.sync, self.policy = sync, policy
    def api(self, method, path, token, data=None):
        assert path.startswith('/api/') and not any(c in path for c in ['?', '#', '\r', '\n'])
        headers = {'Accept': 'application/json', 'Authorization': 'Bearer '+token,
                   'Bitwarden-Client-Version': '2026.7.0'}
        if data is not None: headers['Content-Type'] = 'application/json'
        request = urllib.request.Request('http://127.0.0.1:8080'+path,
            headers=headers, data=json.dumps(data).encode() if data is not None else None, method=method)
        try:
            with urllib.request.build_opener(NoRedirect()).open(request, timeout=20) as response:
                raw = response.read(1024*1024)
                return json.loads(raw) if raw else None
        except urllib.error.HTTPError as e:
            # Never include response/request bodies or bearer values in errors.
            body = e.read(8192).decode('utf-8', errors='replace')
            if '2FA is required' in body:
                raise EnrollmentError('NATIVE_TWO_FACTOR_REQUIRED', 409) from None
            if e.code in [401, 403]: raise EnrollmentError('SESSION_OR_PERMISSION_REQUIRED', e.code) from None
            raise EnrollmentError('NATIVE_POLICY_OR_STATE_REQUIREMENT', 409) from None
    def profile(self, token): return self.api('GET', '/api/accounts/profile', token)
    def account(self, account_id):
        account_id = uid(account_id)
        # Only the public RSA key leaves PostgreSQL. Private/user keys/passwords
        # are tested for presence in SQL and never returned.
        sql = """SELECT json_build_object('uuid',u.uuid,'email',u.email,'enabled',u.enabled,
          'master_password_set',octet_length(u.password_hash)>0,'user_key_present',u.akey<>'',
          'rsa_keypair_present',COALESCE(u.public_key<>'',false) AND COALESCE(u.private_key<>'',false),
          'public_key',u.public_key,
          'sso_binding_unique',NOT EXISTS(SELECT 1 FROM sso_users s JOIN sso_users other
             ON other.identifier=s.identifier AND other.user_uuid<>s.user_uuid WHERE s.user_uuid=u.uuid),
          'sso_identifiers',(SELECT json_agg(s.identifier) FROM sso_users s WHERE s.user_uuid=u.uuid),
          'memberships',(SELECT json_agg(json_build_object('uuid',m.uuid,'org_uuid',m.org_uuid,
            'status',m.status,'atype',m.atype,'access_all',m.access_all,'external_id',m.external_id))
            FROM users_organizations m WHERE m.user_uuid=u.uuid)) FROM users u WHERE u.uuid='%s';""" % account_id
        raw = self.sync.run_psql(sql).strip()
        if not raw: return None
        account = json.loads(raw)
        account['memberships'] = account['memberships'] or []
        account['sso_identifiers'] = account['sso_identifiers'] or []
        account['public_key_fingerprint'] = ''
        account['rsa_ciphertext_bytes'] = 0
        if account['public_key']:
            try:
                key = serialization.load_der_public_key(base64.b64decode(account['public_key'], validate=True))
                assert isinstance(key, rsa.RSAPublicKey) and 2048 <= key.key_size <= 8192
                account['rsa_ciphertext_bytes'] = key.key_size//8
                account['public_key_fingerprint'] = hashlib.sha256(account['public_key'].encode()).hexdigest()
            except (AssertionError, ValueError, TypeError): pass
        return account
    def group_grants(self):
        data = json.loads(self.sync.run_psql("""SELECT json_build_object(
          'groups',(SELECT json_agg(json_build_object('uuid',uuid,'organizations_uuid',organizations_uuid,
             'external_id',external_id,'access_all',access_all)) FROM groups),
          'acls',(SELECT json_agg(json_build_object('groups_uuid',groups_uuid,'collections_uuid',collections_uuid))
             FROM collections_groups));"""))
        return data['groups'] or [], data['acls'] or []
    def security_requirements(self, org, account):
        configuration = Path(self.policy['nativeConfiguration'])
        config = json.loads(configuration.read_text()) if configuration.exists() else {}
        fallback = config.get('email_2fa_auto_fallback', self.policy['emailTwoFactorFallbackDefault'])
        if not isinstance(fallback, bool): raise EnrollmentError('NATIVE_CONFIGURATION_UNVERIFIED', 503)
        if fallback: return []  # Let the unchanged native policy perform its own fallback.
        data = json.loads(self.sync.run_psql("""SELECT json_build_object(
          'required',EXISTS(SELECT 1 FROM org_policies WHERE org_uuid='%s' AND atype=0 AND enabled),
          'present',EXISTS(SELECT 1 FROM twofactor WHERE user_uuid='%s' AND enabled
             AND atype IN (0,1,2,3,4,6,7)));""" % (uid(org), uid(account['uuid']))))
        return ['native_two_factor'] if data['required'] and not data['present'] else []
    def import_existing_person(self, org, email, subject):
        self.sync.apply_import(uid(org), {'members': [{'email': email, 'externalId': uid(subject), 'deleted': False}],
                                         'groups': [], 'overwriteExisting': False})
    def accept_own_invitation(self, org, account, member, token):
        now = int(time.time())
        claims = {'nbf': now-5, 'exp': now+180, 'iss': self.policy['providerOrigin']+'|invite',
                  'sub': uid(account['uuid']), 'email': account['email'], 'org_id': uid(org),
                  'member_id': uid(member['uuid']), 'invited_by_email': None}
        def encode(v): return base64.urlsafe_b64encode(v).decode().rstrip('=')
        message = (encode(b'{"typ":"JWT","alg":"RS256"}')+'.'+encode(json.dumps(claims, separators=(',', ':')).encode())).encode()
        private = serialization.load_pem_private_key(Path(self.policy['serverInviteSigningKey']).read_bytes(), password=None)
        assert isinstance(private, rsa.RSAPrivateKey)
        signature = private.sign(message, padding.PKCS1v15(), hashes.SHA256())
        invite = message.decode()+'.'+encode(signature)
        self.api('POST', '/api/organizations/'+uid(org)+'/users/'+uid(member['uuid'])+'/accept', token, {'token': invite})
    def sync_groups(self):
        service = 'vaultwarden-authentik-group-sync.service'
        was_running = subprocess.run(['systemctl', 'is-active', '--quiet', service]).returncode == 0
        # Join an already running sync, then start a fresh one so a snapshot
        # captured before this membership was created cannot omit the newcomer.
        for _ in range(2 if was_running else 1):
            result = subprocess.run(['systemctl', 'start', service], capture_output=True, timeout=75)
            if result.returncode: raise EnrollmentError('GROUP_SYNC_NOT_COMPLETED', 503)
    def confirm_member(self, org, member, key, token):
        self.api('POST', '/api/organizations/'+uid(org)+'/users/'+uid(member)+'/confirm', token, {'key': key})
