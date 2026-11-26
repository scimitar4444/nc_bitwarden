import copy
import unittest
from enrollment_policy import select_candidates

ORG = '00000000-0000-4000-8000-000000000001'
PERSON = '00000000-0000-4000-8000-000000000002'
GROUP = '00000000-0000-4000-8000-000000000003'
PREFIX = 'https://identity.example.invalid/issuer//'


def fixture():
    return ({'version': 1, 'organizationId': ORG, 'issuerIdentifierPrefix': PREFIX},
            [{'uuid': PERSON, 'is_active': True, 'email': 'person@example.invalid', 'name': 'Synthetic Person',
              'attributes': {'iam_account_kind': 'person', 'iam_directory_class': 'person'}, 'groups': [GROUP]}],
            [{'uuid': 'synthetic-native-user', 'enabled': True, 'email': 'person@example.invalid',
              'sso_identifiers': [PREFIX+PERSON], 'memberships': [], 'master_password_set': True,
              'sso_binding_unique': True,
              'user_key_present': True, 'rsa_keypair_present': True, 'public_key_fingerprint': 'synthetic-hash'}],
            [{'uuid': 'native-house-group', 'external_id': GROUP, 'organizations_uuid': ORG,
              'access_all': False}],
            [{'groups_uuid': 'native-house-group', 'collections_uuid': 'native-house-collection'}])


class EnrollmentPolicyTests(unittest.TestCase):
    def test_existing_initialized_identity_with_scoped_group_is_eligible(self):
        f = fixture(); before = copy.deepcopy(f)
        result = select_candidates(*f)
        self.assertEqual(result['summary']['eligible'], 1)
        self.assertEqual(result['candidates'][0]['membershipType'], 2)
        self.assertFalse(result['candidates'][0]['accessAll'])
        self.assertEqual(f, before)

    def test_existing_invited_confirmed_revoked_or_foreign_membership_preserved(self):
        for status in [0, 1, 2, -1]:
            f = fixture(); f[2][0]['memberships'] = [{'status': status, 'org': 'any-org'}]
            self.assertEqual(select_candidates(*f)['summary']['eligible'], 0)

    def test_wrong_issuer_cannot_bootstrap_by_email(self):
        f = fixture(); f[2][0]['sso_identifiers'] = ['https://other.example.invalid/'+PERSON]
        self.assertEqual(select_candidates(*f)['summary']['eligible'], 0)

    def test_disabled_or_missing_source_denied(self):
        for mode in ['disabled', 'missing']:
            f = fixture()
            if mode == 'disabled': f[1][0]['is_active'] = False
            else: f[1].clear()
            self.assertEqual(select_candidates(*f)['summary']['eligible'], 0)

    def test_shared_service_test_and_unknown_not_implicitly_enrolled(self):
        for kind in ['shared', 'service', 'test', None]:
            f = fixture(); f[1][0]['attributes']['iam_account_kind'] = kind
            self.assertEqual(select_candidates(*f)['summary']['eligible'], 0)

    def test_incomplete_initialization_or_missing_public_key_denied(self):
        for field in ['master_password_set', 'user_key_present', 'rsa_keypair_present', 'public_key_fingerprint']:
            f = fixture(); f[2][0][field] = False
            self.assertEqual(select_candidates(*f)['summary']['eligible'], 0)

    def test_duplicate_native_sso_identity_denied(self):
        f = fixture(); second = copy.deepcopy(f[2][0]); second['uuid'] = 'other'; f[2].append(second)
        self.assertEqual(select_candidates(*f)['summary']['eligible'], 0)

    def test_email_mismatch_or_duplicate_active_source_email_denied(self):
        f = fixture(); f[2][0]['email'] = 'other@example.invalid'
        self.assertEqual(select_candidates(*f)['summary']['eligible'], 0)
        f = fixture(); other = copy.deepcopy(f[1][0]); other['uuid'] = ORG; f[1].append(other)
        self.assertEqual(select_candidates(*f)['summary']['eligible'], 0)

    def test_existing_full_access_group_not_automatically_granted(self):
        f = fixture(); f[3][0]['access_all'] = True
        self.assertEqual(select_candidates(*f)['summary']['eligible'], 0)

    def test_database_ambiguity_is_rejected_even_when_only_one_account_is_selected(self):
        f = fixture(); f[2][0]['sso_binding_unique'] = False
        self.assertEqual(select_candidates(*f)['summary']['eligible'], 0)

    def test_two_authorized_house_groups_are_preserved(self):
        f = fixture(); other = '00000000-0000-4000-8000-000000000099'
        f[1][0]['groups'].append(other)
        f[3].append({'uuid': 'other-native-house', 'external_id': other, 'organizations_uuid': ORG, 'access_all': False})
        f[4].append({'groups_uuid': 'other-native-house', 'collections_uuid': 'other-house-collection'})
        self.assertEqual(select_candidates(*f)['candidates'][0]['nativeGroupIds'], ['native-house-group', 'other-native-house'])

    def test_missing_or_foreign_group_acl_does_not_create_rights(self):
        for mode in ['missing', 'foreign']:
            f = fixture()
            if mode == 'missing': f[4].clear()
            else: f[3][0]['organizations_uuid'] = PERSON
            self.assertEqual(select_candidates(*f)['summary']['eligible'], 0)


if __name__ == '__main__': unittest.main()
