# Local startup optimization; fresh SSO remains the default

The narrow patch below is the independently committed baseline 18b9301. A
separate, disabled-by-default native-authorized resume extension is documented
in `zentral-startup-resume.md`; it is not a session-only shortcut or a deployment.

Baseline from the real TCL test on 04.11.2026: 4,733 ms from opening Warden to
the native unlock response. The first Nextcloud PAGE_FINISHED occurred at
1,993 ms, Authentik at 2,597 ms and the return Nextcloud page at 4,547 ms.
Native status took 86 ms and unlock 55 ms. Vault rendering after key release
was not separately measured. Asset compression is not the demonstrated issue.

These figures are the existing installed baseline, not a measurement of this
local patch. The request-count reductions below do not establish a new end-to-end
opening time or support a claim that most of the five seconds are removed.

## Narrow local changes

- `tryZentralUnlock` calls native unlock directly. The installed Android unlock
  already fetches and verifies a fresh context, checks current binding/status,
  session, document and key revision and opens the stored key. An extra preceding
  status operation repeats that verification. Only explicit NOT_BOUND and
  KEY_REVISION_CHANGED map to a manual fallback. Other errors propagate; profile
  sync, encrypted RSA-key validation, generation checks and failure wiping stay.
- `LoginForm.loadSsoResult` tries this native unlock before requesting browser
  passkey configuration. If native unlock succeeds, browser configuration is
  unnecessary. Missing/failed native unlock retains manual master-password and
  configured passkey fallback. First-account setup and account-checked renewal
  take their existing paths without the native shortcut.
- App native boot starts organization settings but does not wait before mounting
  the login form. It still deletes any plaintext browser-tab key and requires the
  normal fresh SSO flow. It does not attempt session reuse or publish a vault key.
- Only concurrent settings reads share one pending request, keyed by the current
  document's Nextcloud user ID. Missing/nonstring scope never shares. The slot
  clears on either success or failure; no completed result, token, context or
  provider decision is cached. Writes, logout and observed expiry invalidate
  sharing. Old completion cannot clear a newer request. Provider/auth controllers
  continue their existing checks independently of this read-only configuration.
- While initial settings or an actual native automatic unlock is pending, the
  login card shows progress. On completion/failure it shows the existing required
  manual, TOTP, passkey or first-user policy UI. No challenge is auto-submitted,
  hidden after a pending decision, bypassed or weakened.

The validated native initial sync was already passed to `App.loadVault` and
reused. No second successful-path sync was found or claimed as a new saving.

## Deliberately excluded architecture changes

An existing Vaultwarden session/profile and device key are not a substitute for
the current Authentik application access decision. ProviderAccessAllowed is
provider/SSRF protection, not a fresh IAM-role check. Native device trust and an
app access token do not automatically prove current Warden/Vaultwarden-specific
policy access. No session-only fast path is implemented here.

A future authoritative same-subject application access check and explicitly
versioned native capability require separate review and negative tests before
any reuse path can be considered. Existing capability validation must not be
silently broken by adding unknown response fields to already deployed clients.

A direct side-effecting Page GET is likewise excluded: current SSO start changes
PKCE/flow/proof state behind a CSRF-protected POST after actual native capability
verification. A minimal capability-plus-CSRF-POST bootstrap could be evaluated
separately, with return/error/back/refresh and consent-loop protection. It is not
an unreviewed addition to this local patch.

No new server route, GET side effect, native API, token/context cache, authentication
time extension, CSRF/PKCE/CSP change or Authentik configuration is introduced.

## Verification boundary

Regression cases exercise pending-only reads across completion/failure/user
switch/write/expiry, real API wiring, real login controller order and rendered
initial/manual/TOTP/setup states. Native protocol/RSA/lock regression cases
remain in place. Both standard-off and personal-pilot builds are checked.
The patch is local pending independent review and coordinated deployment; the
productive server remains 8bbd8bf. An actual new handset timing comparison is
required after any separately authorized installation.
