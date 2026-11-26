"""State machine for authenticated self-enrollment and unlocked-owner confirmation.

Native membership APIs remain authoritative. Dependencies are injected so the
complete path can be verified against a disposable Vaultwarden instance.
"""
import base64
import copy
import datetime as dt
import hmac
from enrollment_policy import select_candidates, uid


class EnrollmentError(Exception):
    def __init__(self, code, status=409):
        self.code, self.status = code, status
        super().__init__(code)


def verified_application_access(document, subject, now=None):
    now = now or dt.datetime.now(dt.timezone.utc)
    try:
        assert document['contract'] == 'mission-leben.iam.application-access.v1'
        assert uid(document['subject_uuid']) == uid(subject)
        generated = dt.datetime.fromisoformat(document['generated_at'].replace('Z', '+00:00'))
        expires = dt.datetime.fromisoformat(document['expires_at'].replace('Z', '+00:00'))
        assert generated.tzinfo and expires.tzinfo and generated <= now < expires
        assert (expires-generated).total_seconds() <= 300
        return all(document['applications'][name]['allowed'] is True for name in ['warden', 'vaultwarden'])
    except (AssertionError, KeyError, ValueError, TypeError):
        raise EnrollmentError('APPLICATION_ACCESS_UNVERIFIED', 503) from None


class Broker:
    def __init__(self, policy, native, directory, origins):
        self.policy, self.native, self.directory, self.origins = policy, native, directory, origins
        self.org = uid(policy['organizationId'])
        assert policy['confirmationMode'] == 'unlocked-owner-client'
        assert policy['organizationKeyEscrow'] is False

    def actor(self, token):
        if not isinstance(token, str) or not token or len(token) > 8192 or any(c in token for c in '\r\n\0'):
            raise EnrollmentError('SESSION_REQUIRED', 401)
        profile = self.native.profile(token)
        account = self.native.account(uid(profile['id']))
        if not account or not account['enabled']:
            raise EnrollmentError('SESSION_REQUIRED', 401)
        return account

    def target_membership(self, account):
        matches = [m for m in account.get('memberships', []) if m['org_uuid'] == self.org]
        if len(matches) > 1: raise EnrollmentError('AMBIGUOUS_MEMBERSHIP')
        return matches[0] if matches else None

    def eligible(self, account):
        identifiers = account.get('sso_identifiers') or []
        prefix = self.policy['issuerIdentifierPrefix']
        if len(identifiers) != 1 or not identifiers[0].startswith(prefix) or account.get('sso_binding_unique') is not True:
            raise EnrollmentError('SSO_IDENTITY_REQUIRED', 403)
        try: subject = uid(identifiers[0][len(prefix):])
        except ValueError: raise EnrollmentError('SSO_IDENTITY_REQUIRED', 403) from None
        member = self.target_membership(account)
        if account.get('memberships'):
            if len(account['memberships']) != 1 or member is None:
                raise EnrollmentError('EXISTING_MEMBERSHIP_PRESERVED')
            if (member['status'] not in [0, 1] or member['atype'] != 2 or member['access_all']
                    or member.get('external_id') != subject):
                raise EnrollmentError('EXISTING_MEMBERSHIP_PRESERVED')
        source = self.directory.current(subject)
        if source.get('applicationAccessAllowed') is not True:
            raise EnrollmentError('APPLICATION_ACCESS_REQUIRED', 403)
        groups, acls = self.native.group_grants()
        candidate_account = copy.deepcopy(account)
        candidate_account['memberships'] = []
        result = select_candidates(self.policy, source['users'], [candidate_account], groups, acls)
        if len(result['candidates']) != 1:
            raise EnrollmentError('ELIGIBLE_PERSON_AND_SCOPE_REQUIRED', 403)
        return result['candidates'][0]

    def remember(self, candidate, member):
        self.origins.remember(member['uuid'], {
            'organizationId': self.org, 'accountId': candidate['accountId'],
            'subject': candidate['subject'], 'publicKeyFingerprint': candidate['publicKeyFingerprint'],
        })

    def ensure(self, actor, token):
        member = self.target_membership(actor)
        if member and member['status'] == 2:
            return {'state': 'enrolled', 'organizationId': self.org}
        candidate = self.eligible(actor)
        requirements = self.native.security_requirements(self.org, actor)
        if requirements:
            return {'state': 'security_setup_required', 'organizationId': self.org, 'requirements': requirements}
        created = member is None
        if created:
            self.native.import_existing_person(self.org, candidate['email'], candidate['subject'])
            actor = self.native.account(actor['uuid']); member = self.target_membership(actor)
        if member is None or member['atype'] != 2 or member['access_all'] or member['status'] not in [0, 1]:
            raise EnrollmentError('MEMBERSHIP_STATE_CHANGED')
        # Store only identity metadata. Never persist a bearer, invite token,
        # private key, organization key or encrypted confirmation key.
        self.remember(candidate, member)
        if member['status'] == 0:
            try:
                self.native.accept_own_invitation(self.org, actor, member, token)
            except EnrollmentError as error:
                if error.code == 'NATIVE_TWO_FACTOR_REQUIRED':
                    return {'state': 'security_setup_required', 'organizationId': self.org,
                            'requirements': ['native_two_factor']}
                raise
            self.native.sync_groups()
            actor = self.native.account(actor['uuid']); member = self.target_membership(actor)
        elif created:
            self.native.sync_groups()
        if member and member['status'] == 2:
            return {'state': 'enrolled', 'organizationId': self.org}
        if not member or member['status'] != 1:
            raise EnrollmentError('ACCEPTANCE_NOT_COMPLETED')
        return {'state': 'pending_confirmation', 'organizationId': self.org}

    def require_owner(self, actor, check_source=True):
        member = self.target_membership(actor)
        if not member or member['status'] != 2 or member['atype'] not in [0, 1]:
            raise EnrollmentError('ORGANIZATION_ADMIN_REQUIRED', 403)
        if not check_source: return
        identifiers = actor.get('sso_identifiers') or []
        prefix = self.policy['issuerIdentifierPrefix']
        if len(identifiers) != 1 or not identifiers[0].startswith(prefix) or actor.get('sso_binding_unique') is not True:
            raise EnrollmentError('SSO_IDENTITY_REQUIRED', 403)
        source = self.directory.current(uid(identifiers[0][len(prefix):]))
        if source.get('applicationAccessAllowed') is not True:
            raise EnrollmentError('APPLICATION_ACCESS_REQUIRED', 403)

    def pending(self, member_id):
        origin = self.origins.get(member_id)
        if not origin or origin.get('organizationId') != self.org:
            raise EnrollmentError('UNMANAGED_MEMBERSHIP')
        account = self.native.account(origin['accountId'])
        if not account: raise EnrollmentError('MEMBERSHIP_STATE_CHANGED')
        member = self.target_membership(account)
        if not member or member['uuid'] != member_id or member['status'] != 1:
            raise EnrollmentError('MEMBERSHIP_STATE_CHANGED')
        candidate = self.eligible(account)
        if self.native.security_requirements(self.org, account):
            raise EnrollmentError('SECURITY_REQUIREMENTS_NOT_MET', 403)
        if (candidate['subject'] != origin['subject']
                or not hmac.compare_digest(candidate['publicKeyFingerprint'], origin['publicKeyFingerprint'])):
            raise EnrollmentError('PUBLIC_KEY_CHANGED')
        return account, member, candidate

    def queue(self, actor):
        self.require_owner(actor, check_source=False)
        origins = self.origins.all()
        if not origins: return {'organizationId': self.org, 'members': []}
        self.require_owner(actor)
        pending = []
        for member_id in sorted(origins):
            try:
                account, member, candidate = self.pending(member_id)
                pending.append({**candidate, 'membershipId': member['uuid'], 'publicKey': account['public_key']})
            except EnrollmentError:
                continue  # Ineligible/stale/revoked targets never receive keys.
            if len(pending) >= self.policy.get('maxBatch', 10): break
        return {'organizationId': self.org, 'members': pending}

    def confirm(self, actor, token, confirmations):
        self.require_owner(actor)
        if not isinstance(confirmations, list) or not 1 <= len(confirmations) <= self.policy.get('maxBatch', 10):
            raise EnrollmentError('INVALID_CONFIRMATION_BATCH', 400)
        prepared, seen = [], set()
        for value in confirmations:
            if not isinstance(value, dict) or set(value) != {'membershipId', 'accountId', 'subject', 'publicKeyFingerprint', 'key'}:
                raise EnrollmentError('INVALID_CONFIRMATION', 400)
            member_id = uid(value['membershipId'])
            if member_id in seen: raise EnrollmentError('DUPLICATE_CONFIRMATION', 400)
            seen.add(member_id)
            account, member, candidate = self.pending(member_id)
            for key in ['accountId', 'subject', 'publicKeyFingerprint']:
                if value[key] != candidate[key]: raise EnrollmentError('IDENTITY_OR_PUBLIC_KEY_CHANGED')
            encrypted = value['key']
            try:
                assert isinstance(encrypted, str) and encrypted.startswith('4.') and len(encrypted) <= 1500
                wrapped = base64.b64decode(encrypted[2:], validate=True)
                assert len(wrapped) == account['rsa_ciphertext_bytes'] and len(wrapped) >= 256
            except (AssertionError, ValueError, TypeError):
                raise EnrollmentError('INVALID_ENCRYPTED_ORGANIZATION_KEY', 400) from None
            prepared.append((member_id, encrypted))
        # The normal source group import runs before any key release. No direct
        # collection ACL or organization role is introduced by this operation.
        self.native.sync_groups()
        confirmed = []
        for member_id, encrypted in prepared:
            self.require_owner(self.native.account(actor['uuid']))
            self.pending(member_id)  # Recheck live identity/key/state after sync.
            self.native.confirm_member(self.org, member_id, encrypted, token)
            account = self.native.account(self.origins.get(member_id)['accountId'])
            if self.target_membership(account)['status'] != 2:
                raise EnrollmentError('CONFIRMATION_NOT_COMPLETED')
            self.origins.complete(member_id)
            confirmed.append(member_id)
        return {'organizationId': self.org, 'confirmed': confirmed}

    def handle(self, request):
        if self.policy.get('enabled') is not True: return {'enabled': False, 'state': 'disabled'}
        if not isinstance(request, dict) or set(request) - {'operation', 'accessToken', 'providerApiUrl', 'confirmations'}:
            raise EnrollmentError('INVALID_REQUEST', 400)
        if request.get('providerApiUrl') != self.policy['providerApiUrl']:
            raise EnrollmentError('PROVIDER_MISMATCH', 403)
        operation = request.get('operation')
        if operation not in ['ensure', 'queue', 'confirm']: raise EnrollmentError('INVALID_OPERATION', 400)
        token = request.get('accessToken'); actor = self.actor(token)
        if operation == 'ensure': return self.ensure(actor, token)
        if operation == 'queue': return self.queue(actor)
        return self.confirm(actor, token, request.get('confirmations'))
