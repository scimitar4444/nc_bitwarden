import copy
import datetime as dt
import unittest
from enrollment_broker import EnrollmentError
from enrollment_broker import verified_application_access

SUBJECT = '00000000-0000-4000-8000-000000000001'
NOW = dt.datetime(2026, 11, 26, 15, 0, tzinfo=dt.timezone.utc)


def decision():
    return {'contract': 'mission-leben.iam.application-access.v1', 'subject_uuid': SUBJECT,
            'generated_at': NOW.isoformat(), 'expires_at': (NOW+dt.timedelta(seconds=120)).isoformat(),
            'applications': {'warden': {'allowed': True}, 'vaultwarden': {'allowed': True}}}


class ApplicationDecisionTests(unittest.TestCase):
    def test_exact_fresh_two_application_decision_is_required(self):
        self.assertTrue(verified_application_access(decision(), SUBJECT, NOW))

    def test_either_denial_prevents_enrollment(self):
        for name in ['warden', 'vaultwarden']:
            d = decision(); d['applications'][name]['allowed'] = False
            self.assertFalse(verified_application_access(d, SUBJECT, NOW))

    def test_strings_are_not_positive_boolean_decisions(self):
        d = decision(); d['applications']['warden']['allowed'] = 'true'
        self.assertFalse(verified_application_access(d, SUBJECT, NOW))

    def test_wrong_subject_partial_wrong_contract_and_missing_times_fail_closed(self):
        for change in [{'subject_uuid': '00000000-0000-4000-8000-000000000002'},
                       {'applications': {'warden': {'allowed': True}}}, {'contract': 'unknown'}, {'expires_at': ''}]:
            d = decision(); d.update(copy.deepcopy(change))
            with self.assertRaises(EnrollmentError): verified_application_access(d, SUBJECT, NOW)

    def test_expired_future_and_excessive_lifetime_fail_closed(self):
        for start, end in [(-120, -1), (1, 120), (0, 301)]:
            d = decision(); d['generated_at'] = (NOW+dt.timedelta(seconds=start)).isoformat()
            d['expires_at'] = (NOW+dt.timedelta(seconds=end)).isoformat()
            with self.assertRaises(EnrollmentError): verified_application_access(d, SUBJECT, NOW)


if __name__ == '__main__': unittest.main()
