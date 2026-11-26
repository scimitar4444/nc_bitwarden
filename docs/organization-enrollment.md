# Automatic organization enrollment

This optional deployment component onboards an existing, initialized SSO account.
It does not create accounts, assign administrator roles or create collection ACLs.
It is independent of the protected facility-role folder consumer.

## User workflow

1. Open Warden with normal SSO and initialize/unlock the personal vault.
2. If native organization policy requires a second factor, use **Zwei-Schritt-Anmeldung
   einrichten**. Confirm the master password, scan the QR code with an authenticator
   and enter its current six-digit code. Save the recovery code outside the vault.
   Setup and recovery are also available in Warden's security settings.
3. Warden checks current central application access, the unique SSO subject and
   existing source-group grants. It invites and accepts this existing person as an
   ordinary member, preserving native policy checks.
4. An unlocked organization owner/admin Warden client automatically checks the
   queue. It encrypts the organization key with the recipient's verified public
   RSA key and submits native confirmation. No server-side organization key or
   persistent owner credential is introduced.
5. The user's open Warden checks pending confirmation every 15 seconds and loads
   the vault after confirmation. Owners check every 60 seconds. Without an unlocked
   owner/admin, enrollment remains pending; the personal vault remains usable.

Central application access is not evidence of fresh MFA. Native organization
policy is preserved. Existing native authenticators are not replaced. A recovery
code is loaded through a password-protected own-account action; it is never logged.

## Server deployment

The source of the broker and its tests is `scripts/organization-enrollment/`.
Install the three `enrollment_*.py` modules root-owned and non-writable to
`/usr/local/lib/warden-organization-enrollment/`, and the fixed entry point
`warden-enrollment-broker` to `/usr/local/sbin/`. Python 3 and `cryptography` are
required on the Vaultwarden host. Keep the existing directory group-sync and the
central application-access reader; neither is replaced.

Use a dedicated SSH key owned by the Nextcloud web-service user, mode 0600, at
`/var/lib/nextcloud/warden-enrollment/id_ed25519`. Pin the Vaultwarden SSH host key
in `known_hosts` in that directory; never use trust-on-first-use during requests.
The corresponding authorized key must restrict the exact source address and use
`restrict,command="/usr/local/sbin/warden-enrollment-broker"`. It must not permit a
shell, PTY, forwarding or another command. Only `warden-enrollment-v1` is accepted.
This dedicated broker has root access to the native data/signing key and existing
sync credentials and is therefore a privileged component. The fixed operation,
independent native bearer verification and policy checks are mandatory.

Configure `/etc/vaultwarden/organization-enrollment.json` root-only:

```json
{
  "version": 1,
  "enabled": false,
  "organizationId": "<existing organization UUID>",
  "issuerIdentifierPrefix": "<exact SSO issuer identifier prefix>",
  "providerApiUrl": "https://<vaultwarden>/api",
  "providerOrigin": "https://<vaultwarden>",
  "confirmationMode": "unlocked-owner-client",
  "organizationKeyEscrow": false,
  "maxBatch": 10,
  "applicationAccessReader": "/usr/local/sbin/vaultwarden-read-application-access",
  "serverInviteSigningKey": "/srv/vaultwarden/data/vaultwarden/rsa_key.pem",
  "nativeConfiguration": "/srv/vaultwarden/data/vaultwarden/config.json",
  "emailTwoFactorFallbackDefault": false
}
```

The provider, source prefix, local native API port, source reader and configuration
paths must match the deployment. The invitation key above is the existing native
**server signing key**, not the encrypted vault or organization key. It signs a
three-minute self-invitation for the already authenticated account; it never leaves
the server. SMTP may deliver the native invitation notification where enabled.

Configure Nextcloud's system value `warden_enrollment_ssh_host` to the pinned host.
App values are `organization_enrollment_enabled=yes`,
`organization_enrollment_api_url=<exact providerApiUrl>`, and
`organization_enrollment_organization_id=<existing organization UUID>`.
Enable the root policy and app flag only after testing the restricted transport.
No new daemon/timer, database migration, application disable, Nextcloud maintenance
mode or service restart is required.

## Authorization and failure handling

- Verify the current native bearer against the native profile. Never accept a
  browser-supplied actor ID or email as authority.
- Require a unique pinned SSO subject, active canonical person/person identity,
  matching unique email and a cryptographically initialized native account.
- Read the `mission-leben.iam.application-access.v1` projection immediately before
  admission and again before confirmation. Require both application booleans to
  be exactly true, matching subject and an unexpired decision (maximum TTL 300s).
  Exit zero from the reader means evaluated, not allowed. No queued old decision
  is reused and technical errors never trigger removals.
- Require existing authorized source groups and reject group `access_all`. Run
  the existing source import before confirmation; change no collection grants.
- Native organization 2FA and other native policies remain authoritative. A missing
  prerequisite displays setup instead of silently bypassing it.
- Keep existing confirmed, foreign, revoked and privileged memberships unchanged.
  Confirm only metadata-tracked ordinary pending members, after rechecking current
  identity, state, key fingerprint, source access and native prerequisites.
- Keep origin metadata root-only at
  `/var/lib/vaultwarden-group-sync/enrollment-origins-v1.json`. It contains only
  identity/fingerprint/state metadata, never tokens, private keys or key envelopes.
- No secret in CLI arguments, request/error logs or deployment reports. Derived
  master-password verification, authenticator secrets and recovery codes exist
  only transiently for their protected setup action/dialog.

## Verification and rollback

Run the 33 standard-library broker/policy/decision tests:

```sh
cd scripts/organization-enrollment
python3 -m unittest -v test_enrollment_policy.py test_enrollment_broker.py test_application_access.py
```

`native_enrollment_fixture.py` additionally tests a disposable isolated PostgreSQL
and matching custom Vaultwarden image with synthetic accounts/keys only. It
requires Docker and `cryptography`; it does not use production data or keys.
Frontend tests verify real recipient encryption and cancellation after locking or
account change; PHP regressions verify the authenticated proxy/context and SSH
boundary. Run normal `npm run verify`, PHP coding/static checks and the complete
web/native packaging workflow before deploying.

Disable both feature flags to stop new automation. Remove only the dedicated
forced-command key and broker components if rolling back this deployment; preserve
existing source-reader keys, existing sync and native data. Roll back app source
with the deployment's guarded directory exchange, retaining immutable older
assets. Do not delete memberships or rotate organization keys automatically:
already completed native memberships are user data, not disposable deployment
state. Real first-user setup and owner confirmation require interactive acceptance;
a healthy HTTP response or synthetic test is not that acceptance.
