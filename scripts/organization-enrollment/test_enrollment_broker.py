import base64
import copy
import unittest
from enrollment_broker import Broker, EnrollmentError
from test_enrollment_policy import fixture, ORG, PERSON, GROUP, PREFIX

TARGET = '00000000-0000-4000-8000-000000000004'
OWNER = '00000000-0000-4000-8000-000000000005'
MEMBER = '00000000-0000-4000-8000-000000000006'
OWNER_SUBJECT = '00000000-0000-4000-8000-000000000007'
KEY = '4.'+base64.b64encode(bytes(256)).decode()


class Origins(dict):
    def remember(self, member, value): self[member] = value
    def all(self): return dict(self)
    def complete(self, member): self.pop(member)


class Native:
    def __init__(self):
        _, _, accounts, self.groups, self.acls = fixture()
        target = accounts[0]; target['uuid'] = TARGET
        target.update(public_key='synthetic-public-key', rsa_ciphertext_bytes=256)
        owner = copy.deepcopy(target)
        owner.update(uuid=OWNER, email='owner@example.invalid', sso_identifiers=[PREFIX+OWNER_SUBJECT],
                     memberships=[{'uuid': 'owner-membership', 'org_uuid': ORG, 'status': 2,
                                   'atype': 0, 'access_all': True, 'external_id': OWNER_SUBJECT}])
        self.accounts = {TARGET: target, OWNER: owner}; self.calls = []

    def profile(self, token):
        if token not in ['target-token', 'owner-token']: raise EnrollmentError('SESSION_REQUIRED', 401)
        return {'id': TARGET if token == 'target-token' else OWNER}

    def account(self, key): return copy.deepcopy(self.accounts.get(key))
    def group_grants(self): return self.groups, self.acls
    def security_requirements(self, org, account): return []
    def sync_groups(self): self.calls.append(('sync',))
    def import_existing_person(self, org, email, subject):
        self.calls.append(('import', org, email, subject))
        self.accounts[TARGET]['memberships'] = [{'uuid': MEMBER, 'org_uuid': org, 'status': 0,
                                               'atype': 2, 'access_all': False, 'external_id': subject}]

    def accept_own_invitation(self, org, account, member, token):
        assert token == 'target-token' and account['uuid'] == TARGET and org == ORG
        self.calls.append(('accept', member['uuid']))
        self.accounts[TARGET]['memberships'][0]['status'] = 1

    def confirm_member(self, org, member_id, key, token):
        assert token == 'owner-token' and org == ORG and member_id == MEMBER
        self.calls.append(('confirm', member_id))
        self.accounts[TARGET]['memberships'][0]['status'] = 2


class Directory:
    def __init__(self): self.allow = True; self.active = True
    def current(self, subject):
        _, users, _, _, _ = fixture()
        user = users[0]; user['is_active'] = self.active
        if subject == OWNER_SUBJECT: user.update(uuid=OWNER_SUBJECT, email='owner@example.invalid')
        return {'applicationAccessAllowed': self.allow, 'users': [user]}


class BrokerTests(unittest.TestCase):
    def setUp(self):
        self.policy = {**fixture()[0], 'enabled': True, 'confirmationMode': 'unlocked-owner-client',
                       'organizationKeyEscrow': False, 'providerApiUrl': 'https://vault.example.invalid/api', 'maxBatch': 10}
        self.native, self.directory, self.origins = Native(), Directory(), Origins()
        self.broker = Broker(self.policy, self.native, self.directory, self.origins)

    def request(self, op, actor='target', **extra):
        return self.broker.handle({'operation': op, 'accessToken': actor+'-token',
                                   'providerApiUrl': self.policy['providerApiUrl'], **extra})

    def pending(self):
        self.assertEqual(self.request('ensure')['state'], 'pending_confirmation')
        return self.request('queue', 'owner')['members'][0]

    def confirmation(self, candidate):
        return {**{k: candidate[k] for k in ['membershipId', 'accountId', 'subject', 'publicKeyFingerprint']}, 'key': KEY}

    def test_self_enrollment_uses_native_import_accept_and_sync(self):
        self.request('ensure')
        self.assertEqual([c[0] for c in self.native.calls], ['import', 'accept', 'sync'])
        self.assertEqual(self.native.accounts[TARGET]['memberships'][0]['atype'], 2)
        self.assertFalse(self.native.accounts[TARGET]['memberships'][0]['access_all'])

    def test_repeated_self_call_does_not_reinvite_or_change_roles(self):
        self.request('ensure'); self.request('ensure')
        self.assertEqual([c[0] for c in self.native.calls].count('import'), 1)
        self.assertEqual([c[0] for c in self.native.calls].count('accept'), 1)

    def test_complete_flow_then_sync_shows_enrolled(self):
        c = self.pending()
        self.assertEqual(self.request('confirm', 'owner', confirmations=[self.confirmation(c)])['confirmed'], [MEMBER])
        self.assertEqual(self.request('ensure')['state'], 'enrolled')
        self.assertEqual(self.request('queue', 'owner')['members'], [])

    def test_ordinary_user_cannot_read_or_confirm_queue(self):
        self.request('ensure')
        for op in ['queue', 'confirm']:
            with self.assertRaisesRegex(EnrollmentError, 'ORGANIZATION_ADMIN_REQUIRED'): self.request(op)

    def test_no_confirmation_without_user_authenticated_enrollment_origin(self):
        self.request('ensure'); self.origins.clear()
        self.assertEqual(self.request('queue', 'owner')['members'], [])

    def test_revoked_member_never_restored(self):
        self.request('ensure'); self.native.accounts[TARGET]['memberships'][0]['status'] = -1
        self.native.calls.clear()
        with self.assertRaisesRegex(EnrollmentError, 'EXISTING_MEMBERSHIP_PRESERVED'): self.request('ensure')
        self.assertEqual(self.native.calls, [])

    def test_changed_rsa_public_key_blocks_stale_owner_confirmation(self):
        c = self.pending(); self.native.accounts[TARGET]['public_key_fingerprint'] = 'rotated-key'
        with self.assertRaisesRegex(EnrollmentError, 'PUBLIC_KEY_CHANGED'):
            self.request('confirm', 'owner', confirmations=[self.confirmation(c)])
        self.assertNotIn('confirm', [c[0] for c in self.native.calls])

    def test_source_revocation_or_removed_app_access_blocks_key_release(self):
        for mode in ['inactive', 'no-app']:
            self.setUp(); c = self.pending()
            if mode == 'inactive': self.directory.active = False
            else: self.directory.allow = False
            with self.assertRaises(EnrollmentError): self.request('confirm', 'owner', confirmations=[self.confirmation(c)])
            self.assertNotIn('confirm', [c[0] for c in self.native.calls])

    def test_wrong_provider_and_missing_token_fail_before_mutation(self):
        with self.assertRaisesRegex(EnrollmentError, 'PROVIDER_MISMATCH'):
            self.broker.handle({'operation': 'ensure', 'accessToken': 'target-token', 'providerApiUrl': 'https://wrong.invalid/api'})
        with self.assertRaisesRegex(EnrollmentError, 'SESSION_REQUIRED'):
            self.broker.handle({'operation': 'ensure', 'accessToken': '', 'providerApiUrl': self.policy['providerApiUrl']})
        self.assertEqual(self.native.calls, [])

    def test_actor_or_foreign_identity_assertions_not_accepted(self):
        with self.assertRaisesRegex(EnrollmentError, 'INVALID_REQUEST'): self.request('ensure', accountId=OWNER)
        c = self.pending(); value = self.confirmation(c); value['accountId'] = OWNER
        with self.assertRaisesRegex(EnrollmentError, 'IDENTITY_OR_PUBLIC_KEY_CHANGED'):
            self.request('confirm', 'owner', confirmations=[value])

    def test_plaintext_or_short_or_other_encryption_type_rejected(self):
        c = self.pending()
        for key in ['raw-org-key', '2.anything', '4.not-base64', '4.YQ==']:
            value = self.confirmation(c); value['key'] = key
            with self.assertRaisesRegex(EnrollmentError, 'INVALID_ENCRYPTED_ORGANIZATION_KEY'):
                self.request('confirm', 'owner', confirmations=[value])
        self.assertNotIn('confirm', [c[0] for c in self.native.calls])

    def test_disabled_policy_does_not_contact_native_or_directory(self):
        self.policy['enabled'] = False
        self.assertEqual(self.request('ensure')['state'], 'disabled')
        self.assertEqual(self.native.calls, [])

    def test_existing_owner_remains_owner_without_reenrollment(self):
        before = copy.deepcopy(self.native.accounts[OWNER])
        self.assertEqual(self.request('ensure', 'owner')['state'], 'enrolled')
        self.assertEqual(self.native.accounts[OWNER], before)
        self.assertEqual(self.native.calls, [])

    def test_native_two_factor_policy_is_preserved_and_reported(self):
        def reject(*args): raise EnrollmentError('NATIVE_TWO_FACTOR_REQUIRED')
        self.native.accept_own_invitation = reject
        result = self.request('ensure')
        self.assertEqual(result['state'], 'security_setup_required')
        self.assertEqual(result['requirements'], ['native_two_factor'])
        self.assertEqual(self.native.accounts[TARGET]['memberships'][0]['status'], 0)
        self.assertNotIn('confirm', [c[0] for c in self.native.calls])

    def test_missing_native_factor_can_be_reported_without_an_invitation(self):
        self.native.security_requirements = lambda *_: ['native_two_factor']
        result = self.request('ensure')
        self.assertEqual(result['state'], 'security_setup_required')
        self.assertEqual(self.native.calls, [])

    def test_lost_factor_prevents_queueing_and_confirmation_key_release(self):
        c = self.pending()
        self.native.security_requirements = lambda *_: ['native_two_factor']
        self.assertEqual(self.request('queue', 'owner')['members'], [])
        with self.assertRaisesRegex(EnrollmentError, 'SECURITY_REQUIREMENTS_NOT_MET'):
            self.request('confirm', 'owner', confirmations=[self.confirmation(c)])
        self.assertNotIn('confirm', [c[0] for c in self.native.calls])


if __name__ == '__main__': unittest.main()
