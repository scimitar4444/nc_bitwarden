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

Deployments require the explicitly authorized scanner pilot and fresh file,
configuration, Talk, mount, backup and rollback checks. This contract does not
authorize public push/tag/release, OTA, IAM changes or Android/MDMesh activation.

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

An explicit click on “Scan TOTP QR code” starts one native capture. A valid
result is parsed independently again in Warden and immediately emits exactly
one `accept` event into the current editable own draft. There is no preview,
second dialog, “Use in this item” or “Discard” step. A quiet translated message
says “QR code inserted. Save the item to keep it.” without another action.

The form independently checks eligibility, saving/session state and URI again,
then changes **only `form.totp`**, including replacement of an existing TOTP
value. No item name, password, ownership or other field changes. The existing
item Save action remains the only normal encryption/API write. No implicit
save, clipboard operation or native persistence is introduced.

Cancel, timeout, errors, hiding, locking, navigation and unmount preserve the
prior form. Item identity/type/organization/collections/personal-folder changes
invalidate pending results. The context watcher runs synchronously, including
when a destination changes and changes back in one tick. A revision plus the
captured context rejects late results before parsing/adoption. Starting B after
cancelling A prevents a late A result/finally from adopting or clearing B's busy
state. No URI/code preview or timer is retained outside the normal form draft.

## Local verification and remaining acceptance

Tests execute the real QR parser, bridge client, component and form adoption
handler with synthetic QR values. They check optional native support without
any personal-vault marker, own editable targets, organization/read-only/expired/
saving/degraded forms, destination changes, manual fallback, strict URI
validation, error schemas and lifecycle/timeout/cancellation. An explicit scan
emits nothing while pending, emits once directly on valid success and never
emits on invalid/cancelled/stale results. No extra acceptance action or automatic
Save is present. Existing SSO, onboarding, key/resume, relay, import and
navigation suites remain required, together with l10n, ESLint, source/built
preflight, PHP syntax and web/native builds.

The complete update archive retains all 172 JS/CSS assets of the last confirmed
209-file `e813f4e` deployment byte-for-byte, selects fresh aliases and includes
no personal-scope implementation. Fresh productive checks are required before
installation. The smaller standalone package cannot blindly replace a folder
that contains older immutable assets.

The Android owner reports prior real TCL acceptance of camera, QR reading,
draft adoption, explicit Save and reopen with a running TOTP code on app
0.27.0/112 source `2321e3d28ce54671883a2d8a7bc43a8f7ed11c87`. The first camera
permission prompt interrupts that attempt; a second explicit scan works.
Current installed Android source `366e3d11b2b0d8d83f1244883f04b2c1a0ad09e7`
adds a separate visible Cancel footer and rejects queued decoder frames after
cancellation. The user confirmed that Cancel is visible; actual camera closure
and screen-off are not separately confirmed. Native bridge version 1 and server
access gates are unchanged; this Warden update needs no new Android build.

Still open on the handset: the new direct scan-to-draft behavior, explicit Save
and reopen with this behavior, Cancel preserving the existing draft, and camera
closure on Cancel/screen-off. Browser/shared vault and old 0.26 compatibility
also require real-client acceptance. Local checks cannot prove hardware
behavior. No seeds, generated codes or vault contents are retained in evidence.
