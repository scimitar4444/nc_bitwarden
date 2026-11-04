# Local startup-resume extension — disabled by default

This is a separate local candidate on top of 18b9301. No new production build,
release, app install or activation is implied. Existing production 8bbd8bf and
Android 481b592 remain the comparison baseline.

## Compatibility and selection

Both `VITE_WARDEN_ZENTRAL_UNLOCK_PROTOTYPE=true` and the additional
`VITE_WARDEN_ZENTRAL_SESSION_RESUME_PROTOTYPE=true` are required in Warden.
The existing server flag and exact pilot UID list still gate authenticated
context verification. Default builds and the previous pilot build do not resume.

Only the canonical HTTPS top-level Warden root, without query/fragment, with
the actual frame-bound native bridge, exactly one `MissionLebenWardenRelay/1`
and one `MissionLebenWardenResume/1` whitespace-delimited user-agent token may
attempt the new operation. Tokens select a protocol attempt; they never prove
identity, device trust, application access or permission to release a key.
Duplicate/unsupported versions, missing markers or a noncanonical document
cannot send a resume request. All existing bridge origin/URL/frame/lifecycle
and strict response validation remain in force.

The existing capabilities response stays exactly unchanged. Old APKs lack the
new marker and use full SSO. A new APK with an old web client also keeps full SSO.
Even a false marker on an old native client can only cause an unsupported
operation followed by full SSO; it cannot authorize a key.

The version-1 request is exactly `{version, requestId, operation:"resume"}`.
Success is exactly `{userKey}` in the normal correlated response envelope,
using the existing canonical 64-byte key encoding. No JS account, URL, token,
grant, identity or allow field is accepted. `APP_ACCESS_DENIED` and
`APP_ACCESS_UNAVAILABLE` are the only additional fixed error codes. Unknown
fields, versions, oversized envelopes and malformed keys remain rejected.

## Native authorization contract — required before activation

A compatible native implementation must perform these checks independently of
all JS hints before **every** context/key/binding operation, including resume:

- Use its own current Android OAuth access token to check the fixed applications
  `warden` and `vaultwarden` at the authoritative Authentik `check_access` API.
  Each result must be an actual boolean `passing === true`; no cached grant,
  administrator token, `for_user`, caller-selected URL or JS allow bit is valid.
- Keep HTTPS verification, fixed origin, no redirects, bounded response size and
  no token/body/URL-query logging. Revalidate active subject, session epoch,
  device/lock/enrollment and the cryptographically available session key around
  asynchronous work. Unsupported/no checker, denied access, errors, expiry or a
  changed subject/lock fail before key release.
- Then perform the existing fresh nonce-bound Nextcloud context/profile GET and
  exact NC UID, vault UUID, provider and encrypted-key-revision binding checks.
  Use the existing authenticated encrypted native key storage and lifecycle
  invalidation; no plaintext browser key is restored or persisted.

The flow owner reviewed the current application policy as user-field based and
the API as an uncached policy evaluation for the token's authenticated user.
ProviderAccessAllowed itself is only provider/SSRF protection. Future policy
changes involving authorization-request, provider/scope, authentication age or
MFA context require renewed equivalence review; checks on just a vault token,
device, profile or old launcher are not substitutes. Today the separately read
Vaultwarden setting is `sso_auth_only_not_session=true`; IdP-cookie logout alone
does not prove revocation of every native/Nextcloud/Vault session.

## Frontend path and fallback

The attempt occurs only at initial mount after successfully loaded SSO-only
configuration, before automatic SSO. Any SSO return (including complete,
twofactor or error) is processed first. Reauthentication with unsaved work,
manual-login configurations and first-user setup stay on their existing paths.
An uninitialized account cannot pass the existing native server-context
requirements for encrypted account/private keys and must use full SSO/setup.

After a native response, Warden immediately performs a current vault sync,
authenticates the returned key against the encrypted RSA private key and checks
document generation and bridge availability before emitting login. App still
waits for organization settings before publishing a vault. The validated sync
is reused; no extra successful-path sync or key storage is introduced.

Missing binding, changed key, unsupported client, denied/unavailable access,
expired/missing session and malformed proof release no vault and follow the
previous full SSO path. A stale lifecycle generation instead aborts without
navigation, so lock/pagehide/account-switch cannot cause a delayed SSO start.
There is one attempt per mount, no retry timer, silent enroll/set-password,
server GET side effect, auth-flow change or extension of token/session lifetimes.

## Evidence required

Local tests cover strict marker/build/document gating, unchanged capabilities,
exact request/result shapes, grant errors, RSA validation, lock invalidation,
actual startup ordering and return/manual/reauth/fallback paths. Native tests,
independent security review and a real read-only API pilot proof are separate
requirements before enabling any candidate. No faster device opening has been
measured yet. Before any separately authorized install, repeat the coordinated
Talk gates, production baseline/config/PRF checks, backup, guarded rollback and
immutable HTTP asset verification, then measure the actual handset opening.
