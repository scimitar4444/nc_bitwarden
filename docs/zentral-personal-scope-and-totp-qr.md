# Local candidate: personal vault and optional native TOTP capture

This is a local Warden 2.8.0 development candidate based on `42e3926`.
It is not installed, published or an Android APK release. Existing 0.26.0
clients retain manual TOTP entry. No camera bridge is required for personal-only
vault presentation, and no IAM, Vaultwarden core, tile or group change is made.

## Personal scope: what is actually limited

The new personal-native build enables both the existing native flags and
`VITE_WARDEN_ZENTRAL_PERSONAL_VAULT=true`. It sets
`X-Warden-Vault-Scope: personal` through a local API wrapper. Server selection
requires the **new** exact `MissionLebenWardenPersonal/1` user-agent feature
marker once, in addition to the existing valid regular Native/Relay/Resume,
version/build and personal-employee marker contract. A header alone, missing or
old marker never enables the new mode. Invalid/duplicate/unsupported personal
markers fail closed before app JS or scoped API forwarding.

This is an explicit product-feature opt-in, never an account/key authorization.
The Android owner must emit the marker only in the coordinated new test build
for the controlled pilot. **Existing 0.26.0 without this marker keeps its former
native UI and authorized organization behavior until a separately authorized
rollout.** Old prototype clients remain under their existing original gates.
The browser keeps its ordinary full authorized view. A third distinct personal
entry/build prevents changing those clients merely by deploying shared source.
The existing server native feature gate also remains required for page loading.
No sticky scope is written to shared PHP sessions, configuration, tokens or
preferences. Proxy responses use `Cache-Control: no-store, private` and vary on
cookie, user agent and scope, so a cache cannot mix representations.

- The Warden `/api/sync` response contains only explicitly personal ciphers,
  personal folders, own profile/unlock data and empty collection/policy lists.
  Own profile fields are allowlisted; organization keys, organizations,
  providers and unknown containers are not forwarded. The own encrypted RSA
  private key is retained for the existing native key verification.
- `/api/ciphers` is projected similarly. Cipher reads, updates, partial updates,
  delete/restore and all attachment transfers reject organization-owned or
  ambiguous targets. Existing targets are read from Vaultwarden before a write
  or binary transfer; the request's claimed owner is never sufficient.
- Organization/collection routes and share/owner-transfer operations are denied
  before forwarding. Nonempty organization/collection fields in create/update
  payloads are rejected before legacy body normalization can strip them. No
  organization cipher is converted to a personal cipher or reencrypted.
- Ownership must contain an explicit null/empty organization ID; contradictory
  aliases, nonempty collection assignments and malformed/missing ownership are
  excluded. Known camel/Pascal response variants are supported.
- A second native-only projection runs before WebCrypto, so an older/full sync
  response does not cause organization decryption. Native navigation/search,
  item assignment, bulk actions and settings omit organization destinations.
  New items use the personal vault. Personal folder moves still work.
- Chrome CSV import was already personal-only; it retains its existing account
  binding, preview, limits, duplicate/conflict checks, explicit confirmation and
  encrypted-create-only behavior. Its sync and writes now also carry the scope.
  Browser destination preferences are preserved when the native app saves an
  item or settings. Native folder/category/item selection uses separate local
  navigation keys, without importing an older shared-collection selection.

**Boundary:** Vaultwarden still returns the user's full authorized encrypted
`/sync` to the Warden PHP proxy. Warden filters it before HTTP delivery to the
native web view. This is more than hiding controls, but it is not a narrower
Vaultwarden token/IAM permission or an upstream personal-only sync. It also does
not retroactively erase data loaded by an older running page. Account settings
and own account/master-password management remain account-wide. Per-target
checks are not an atomic Vaultwarden transaction against simultaneous changes
from another client; existing Vaultwarden authorization/conflict checks remain
authoritative. No claim of a new security isolation boundary is made.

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
The user checks the service, explicitly chooses “Use in this item” and confirms
replacement of an existing form key. This changes **only `form.totp`**. The
existing item Save action performs the normal encryption and API write; no new
item, implicit save, clipboard operation or native persistence is introduced.
Cancel/discard closes the preview and preserves the prior form value. Hiding,
locking, form/context/eligibility changes clear pending data and invalidate late
results. JS strings cannot be securely zeroed; references/timers are discarded
promptly, without persisting the URI outside the existing form draft.

## Local verification and still-required acceptance

Tests execute the actual controller, App load/operation functions, API adapter,
QR component controller and bridge client with synthetic data. They cover
native/browser separation, data projection before decryption, org operations
and all attachment routes, hostile ownership/path/body variants, native and
browser actions, QR validation, malformed/foreign replies, timeout, cancellation,
form switches, read-only/expired state, confirmation and draft-only adoption.
Existing SSO/onboarding, grant, key, relay, resume, import and phone-navigation
tests remain required. Run `npm run verify` and a native-flag build, PHP coding
standard and Psalm before handing off a candidate.

Still open: native camera implementation/review, real supported-device scanning,
first camera permission, cancellation with unchanged form values, successful
retry, screen-off/lifecycle behavior, existing-key replacement and explicit
Save/reopen, normal browser organization acceptance and old 0.26 manual-entry
acceptance. No physical-phone or production acceptance follows from local tests.
The local package must use fresh web/native/personal/settings/update aliases
and retain all prior production static assets byte-for-byte. Packaging is not
authorization to install it or to enable the new app marker broadly.
