"""Read-only candidate selection for ordinary, identity-bound SSO enrollment.

This module neither invites users nor changes memberships, roles, keys or ACLs.
All later operations must revalidate this decision against fresh directory data.
"""
from collections import Counter
import uuid


def uid(value):
    return str(uuid.UUID(str(value)))


def select_candidates(policy, directory_users, native_accounts, native_groups, native_acls):
    assert policy['version'] == 1
    org = uid(policy['organizationId'])
    prefix = policy['issuerIdentifierPrefix']
    assert prefix.startswith('https://') and prefix.endswith('/')
    subjects = {}
    emails = Counter()
    for user in directory_users:
        key = uid(user['uuid'])
        assert key not in subjects, 'Duplicate source identity'
        subjects[key] = user
        if user.get('is_active'):
            emails[str(user.get('email', '')).strip().lower()] += 1
    directory_native = {}
    grants = Counter(a['groups_uuid'] for a in native_acls or [])
    for group in native_groups:
        if group['organizations_uuid'] != org or not group.get('external_id'):
            continue
        try: key = uid(group['external_id'])
        except ValueError: continue  # Consumer-specific groups are separate.
        assert key not in directory_native, 'Ambiguous native directory group'
        directory_native[key] = group
    linked = []
    for account in native_accounts:
        identifiers = account.get('sso_identifiers') or []
        subject = None
        if len(identifiers) == 1 and identifiers[0].startswith(prefix):
            suffix = identifiers[0][len(prefix):]
            try:
                parsed = uid(suffix)
                if suffix == parsed: subject = parsed
            except ValueError: pass
        linked.append((account, subject))
    counts = Counter(subject for _, subject in linked if subject)
    candidates, skipped = [], []
    for account, subject in linked:
        reason = None
        source = subjects.get(subject)
        attrs = source.get('attributes', {}) if source else {}
        email = str(account.get('email', '')).strip().lower()
        memberships = account.get('memberships') or []
        if memberships:
            reason = 'existing_membership_preserved'
        elif not account.get('enabled'):
            reason = 'native_account_disabled'
        elif subject is None or counts[subject] != 1 or account.get('sso_binding_unique') is not True:
            reason = 'missing_or_ambiguous_pinned_sso_binding'
        elif source is None or not source.get('is_active'):
            reason = 'missing_or_inactive_source_identity'
        elif attrs.get('iam_account_kind') != 'person' or attrs.get('iam_directory_class') != 'person':
            reason = 'not_active_person_person'
        elif not email or str(source.get('email', '')).strip().lower() != email or emails[email] != 1:
            reason = 'email_identity_mismatch_or_ambiguity'
        elif not all(account.get(k) is True for k in ['master_password_set', 'user_key_present', 'rsa_keypair_present']):
            reason = 'vault_initialization_incomplete'
        elif not account.get('public_key_fingerprint'):
            reason = 'public_key_unavailable'
        selected = [directory_native[g] for g in source.get('groups', []) if g in directory_native] if source else []
        if reason is None and any(g['access_all'] for g in selected):
            reason = 'would_gain_group_full_access'
        selected = [g for g in selected if grants[g['uuid']]]
        if reason is None and not selected:
            reason = 'no_existing_authorized_collection_group'
        if reason:
            skipped.append({'accountId': account['uuid'], 'reason': reason})
            continue
        candidates.append({'accountId': account['uuid'], 'subject': subject, 'email': email,
                           'displayName': source.get('name', source.get('username', '')),
                           'publicKeyFingerprint': account['public_key_fingerprint'],
                           'groupExternalIds': sorted(g['external_id'] for g in selected),
                           'nativeGroupIds': sorted(g['uuid'] for g in selected),
                           'membershipType': 2, 'accessAll': False})
    return {'candidates': sorted(candidates, key=lambda c: c['subject']), 'skipped': skipped,
            'summary': {'eligible': len(candidates), 'skipped': len(skipped),
                        'skipReasons': dict(Counter(s['reason'] for s in skipped)),
                        'targetOrganization': org, 'newAccountsCreated': False,
                        'grantsChanged': False, 'protectedRoleFoldersActivated': False}}
