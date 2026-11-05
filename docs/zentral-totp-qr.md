# Local candidate: optional native TOTP QR capture

This local Warden 2.8.0 candidate contains the scanner only. The previously
prepared personal-vault restriction is deferred on the local branch
`agent/zentral-personal-vault-deferred-20261105` at `5c19429`; its old candidate
is withdrawn. It must not be installed as part of the scanner update.

## Existing vault behavior stays intact

The browser and existing native clients retain their authorized personal and
organization items, navigation, search, lists, creation, editing, imports and
actions. There is no response projection, API scope header, ownership rewrite,
new personal-view entry, server scope gate or personal-only build. Server API,
client classification and page selection match the prior `42e3926` source.
The usual entry aliases are refreshed solely to avoid immutable-cache conflicts.

The optional scanner works in the existing native build. It does **not** depend
on `MissionLebenWardenPersonal/1` or `VITE_WARDEN_ZENTRAL_PERSONAL_VAULT`.
Warden mounts the capture control only for an existing supported native session
and an editable own login/TOTP form whose current destination is the personal
vault. A separate `MissionLebenWardenTotp` bridge plus a successful
`capabilities` reply supplies scanner availability. Existing 0.26 without that
bridge retains manual input; browsers have no native camera action. The native
PersonalEmployee/session/access checks below remain mandatory; personal device
eligibility must not be confused with a restriction on visible vault contents.

Only a local source/package is authorized here: no server/device action,
installation, IAM change, public push/tag/release or Android APK is performed.

## Native scanner contract, version 1

Use a **separate** `WebViewCompat.addWebMessageListener` named
`MissionLebenWardenTotp`. Do not extend the key/unlock/resume bridge.

Allowed document: top frame, exact
`https://nextcloud.mission-leben.de/apps/nc_bitwarden/`, no query, fragment,
credentials or other path. Native must enforce the origin/frame/path again,
current unlocked app session, server-confirmed `PERSONAL_EMPLOYEE` enrollment
and existing own application-access checks. User-agent or JS values are not
proof of enrollment/account rights. No account, subject, key or provider
assertion is sent from JS. Scanning must work without requiring a stored Warden
phone-key binding after an ordinary successful manual vault unlock.

Requests are JSON strings with **exactly** these keys:

```json
{"version":1,"requestId":"<UUID v4>","operation":"capabilities"}
{"version":1,"requestId":"<UUID v4>","operation":"scanTotp"}
{"version":1,"requestId":"<same pending scan UUID>","operation":"cancel"}
```

Native must enforce a maximum of **1024 UTF-8 bytes before JSON parsing**.
Reject duplicate fields, additional fields, arrays/nonobjects, wrong types,
noncanonical/non-v4 UUIDs and non-integer version tokens (including `1.0`,
strings and booleans); the version must be integer `1` and operation one of the
three exact case-sensitive values. Reject before any native access or camera
action. The canonical request ID is lower-case UUID v4 with RFC variant bits.

Only one request may be pending. `capabilities` is read-only, must never open
the camera or a permission prompt, and times out after 3 seconds. `scanTotp`
is triggered only by a button click; its timeout is 90 seconds. `cancel` is
idempotent, scoped to that pending scan, produces no response and stops camera
use immediately. Duplicate or foreign IDs cannot replace another scan.

Replies are delivered via `MissionLebenWardenTotp.onmessage({data: json})` with
the same ID, exact schema and maximum 16,384 UTF-8 bytes:

```json
{"version":1,"requestId":"<same UUID>","ok":true,"result":{"scanTotp":true}}
{"version":1,"requestId":"<same UUID>","ok":true,"result":{"uri":"otpauth://totp/<label>?secret=<base32>&issuer=<issuer>"}}
{"version":1,"requestId":"<same UUID>","ok":false,"error":{"code":"CANCELLED"}}
```

The first success shape is only for capabilities (`false` is also valid);
the second is only for scanning. No extra fields, seed property, image,
diagnostic text, URI in an error, account identifier or token is allowed.
Known error codes: `CANCELLED`, `PERMISSION_DENIED`, `UNSUPPORTED`,
`SESSION_LOCKED`, `PERSONAL_MODE_REQUIRED`, `INVALID_TOTP_QR`, `HOTP_UNSUPPORTED`,
`TOTP_MIGRATION_UNSUPPORTED`, `APP_ACCESS_DENIED`, `APP_ACCESS_UNAVAILABLE`,
`INTERNAL_ERROR`. Preserve the existing distinction between an actual own
application-access denial and an unavailable verification service. Both abort
the scan without adopting data, saving, clearing form values or automatic retry.
Unknown/malformed errors become
a fixed generic message. Native may identify HOTP/migration locally and return
only the code, without sending their data to Warden.

Native camera capture/decoding must stay local/offline, request only camera
permission on the explicit scan click and accept one QR. No gallery/file
import, screenshots, frame persistence, remote decoder, intents/URLs,
clipboard, logs, analytics, crash breadcrumbs or diagnostic attachments may
carry frames, QR text or seeds. The result goes only to the still-current
requesting Warden document after native session/access revalidation.
Both the scan start and result delivery require fresh existing own Warden and
Vaultwarden AppAccess checks; unavailable verification fails closed. Capabilities
does not perform those network checks, a key/context read or camera access.

Use a same-activity camera overlay compatible with the existing Warden lifecycle
guards. Do not disable or bypass app/page locking to keep a scanner alive.
Backgrounding, lock, actual page hiding, navigation, reload, form destruction,
account/document change or timeout cancels the scan and discards its result.
If the permission dialog causes a real hide/lock, cancel and let the user retry
after permission is granted. A late callback must not reopen/unlock the vault.

## Frontend behavior and validation

`TotpQrCapture.vue` appears only after `capabilities.scanTotp === true`, in an
open editable personal login/TOTP form. Organization, read-only, degraded,
headless or expired/saving forms cannot adopt a scan. No camera action happens
on mount. Old clients without the bridge show only the existing manual input.

`parseScannedTotp` accepts only one standard `otpauth://totp/` URI, at most
8192 characters, with a nonempty account label, valid Base32 including padding
and unused-bit checks, unique known parameters, matching path/query issuer,
SHA1/SHA256/SHA512, 6 or 8 digits and integer period 1–300 seconds. No counter,
unknown parameters, credentials, fragment, controls, raw secret-only QR, HOTP,
migration batch or arbitrary URL. It does not use the older permissive manual
parser's integer clamping or algorithm normalization to accept invalid QR data.
Errors are fixed codes and never include the scanned input.

The preview shows issuer/account and a live current code, never the seed/URI.
The user checks the service and explicitly chooses “Use in this item”. This
single action replaces an existing form key without a second browser dialog
and changes **only `form.totp`**. Repeated clicks after adoption emit nothing. The
existing item Save action performs the normal encryption and API write; no new
item, implicit save, clipboard operation or native persistence is introduced.
Cancel/discard closes the preview and preserves the prior form value. Hiding,
locking, form/context/eligibility changes clear pending data and invalidate late
results. JS strings cannot be securely zeroed; references/timers are discarded
promptly, without persisting the URI outside the existing form draft.

## Local verification and remaining acceptance

Tests execute the real QR parser, bridge client, component and form adoption
handler with synthetic QR values. They check optional native support without
any personal-vault marker, allowed personal drafts, existing organization items,
read-only/degraded forms, changed destinations, manual fallback, strict URI
validation, error schemas, lifecycle/timeout/cancellation, no adoption before
the explicit action and exactly one immediate draft-only adoption without a
browser confirmation. Existing SSO, onboarding, key/resume, relay, import and
navigation suites remain required, together with l10n, ESLint, source/built
preflight, PHP syntax/coding standard, Psalm and web/native builds.

The complete local update archive retains all 156 JS/CSS assets of the last
confirmed 193-file scanner-only deployment byte-for-byte, selects new aliases and includes
no personal-scope implementation. It is assembled from that already verified
local snapshot, without treating it as a fresh production readback. The smaller
standalone package is not a drop-in replacement for a production folder that
contains older immutable assets.

The Android owner reports real TCL acceptance of camera, QR reading, draft
adoption, explicit Save and reopen with a running TOTP code on app 0.27.0/112
(source `2321e3d28ce54671883a2d8a7bc43a8f7ed11c87`). The first camera permission
prompt interrupts that attempt; a second explicit scan works. No vault content,
seeds or generated codes are retained in the evidence.

Still open on the handset: adoption without the second dialog after this
update, discard with intact form data, and camera closure on cancel/screen-off.
Browser/shared
vault and old 0.26 compatibility must also be accepted on real clients. Local
checks cannot prove hardware behavior. Production installation and publication
remain separate actions after coordination.
