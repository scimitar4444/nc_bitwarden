# Zentral vault unlock prototype — frozen protocol 1

Initial local development, 2026-11-03. Basis132c63a. At that stage no deployment,
OTA or production activation. A later explicitly authorized, single-user pilot
is documented separately in zentral-prototype-result.md and deployment evidence.
Existing WebAuthn-PRF configuration remains separate. **FINAL: native authenticated
GET using CookieManager; NO prepare, mint, ticket or redeem endpoint.** Earlier
crossed ticket proposals are superseded. Both tasks acknowledged this final GET.

## Guards

Warden build flag VITE_WARDEN_ZENTRAL_UNLOCK_PROTOTYPE=true; Nextcloud appconfig
nc_bitwarden/zentral_unlock_prototype_enabled=yes and an explicit JSON array
nc_bitwarden/zentral_unlock_prototype_users containing the exact authenticated
Nextcloud UID. Missing/malformed/empty scope denies. Disabled by default.
Android flag ML_WARDEN_UNLOCK_PROTOTYPE also disabled by default.
Android uses AndroidX addWebMessageListener, exact allowed HTTPS origin and exact
Warden entry path, main frame only, personal mode and a cryptographically unlocked
Zentral session. No wildcard origin, iframe, addJavascriptInterface or generic
window.postMessage listener. Object window.MissionLebenWarden.postMessage; replies
via its .onmessage event.data string (frame-bound JavaScriptReplyProxy).

## Bridge

JSON strings, maximum4096 UTF-8 bytes, exact fields, UUIDv4 requestId each time:

```json
{"version":1,"requestId":"<UUIDv4>","operation":"capabilities"}
{"version":1,"requestId":"<UUIDv4>","operation":"status"}
{"version":1,"requestId":"<UUIDv4>","operation":"enroll","userKey":"<base64url64bytes>"}
{"version":1,"requestId":"<UUIDv4>","operation":"unlock"}
{"version":1,"requestId":"<UUIDv4>","operation":"forget"}
```

No JS account/provider/URL/cookie/header/identity fields accepted. Replies:

```json
{"version":1,"requestId":"<UUIDv4>","ok":true,"result":{}}
{"version":1,"requestId":"<UUIDv4>","ok":false,"error":{"code":"NOT_BOUND"}}
```

Results: capabilities{supported:true}, status{bound:boolean,requiresRelink:boolean},
enroll{bound:true}, forget{bound:false}, unlock{userKey:string}. userKey is present
ONLY in enroll request/unlock response. Master password is never sent to native.
Enrollment and forget require explicit native confirmation, no second biometric
prompt. Existing binding cannot be silently overwritten. Unlock after successful
SSO and bound status is automatic, without another password/biometric prompt.

## Independent native HTTPS context verification

Before status/enroll/unlock/forget, Android itself fetches ONLY:

GET https://nextcloud.mission-leben.de/apps/nc_bitwarden/api/device-unlock/context?challenge=<nonce>

Nonce: fresh native32random bytes, canonical unpadded base64url43chars. Cookie is
read directly from Android CookieManager for the exact allowlisted Nextcloud
HTTPS URL, never supplied by JS. No redirects or caller-selected URLs/headers.
Do not log cookies or full requests. Warden validates current Nextcloud session,
SSO marker/provider match and server-held Vaultwarden token, then independently
requests /api/accounts/profile over HTTPS with redirects disabled. No identity
is inferred from client JSON, email hints or unverified JWT payloads.

200 JSON exactly:

```json
{
 "version":1,
 "enabled":true,
 "challenge":"<native43char nonce>",
 "issuedAt":1793720000,
 "expiresAt":1793720030,
 "nextcloudUserId":"<authenticated server UID>",
 "vaultUserId":"<lowercase verified profile.id UUID>",
 "email":"<trimmed lowercase verified profile.email>",
 "providerUrl":"https://pw.mission-leben.de",
 "keyRevision":"<64 lowercase hex SHA256 of exact encrypted profile.key UTF-8>"
}
```

Native validates nonce, all types, issuedAt/expiresAt/current time and strict
provider/account binding. HTTP failures {version:1,error:{code}}:400INVALID_REQUEST,
401SESSION_LOCKED,403FEATURE_DISABLED/ACCOUNT_MISMATCH,503CONTEXT_UNAVAILABLE.
All responses Cache-Control:no-store, Pragma:no-cache. No provider exception,
key material, OIDC/access/refresh tokens or arbitrary upstream body in output.
Uninitialized/missing/inconsistent UUID/key/private-key data fails closed.
Classic login, pending/replaced SSO flow, expired/missing session or changed
provider cannot authorize native key operations.

## Binding and key format

User key: canonical unpadded base64url86chars decoding exactly64bytes =
encKey[32]||macKey[32]. Never master password or derived master key.
Android wraps using a distinct domain-separated key rooted in the already
biometrically released Zentral Session-DEK, with authenticated associated data
binding all fields. Signature-only DeviceIdentity is NOT the wrapping key.

Enrollment requires trusted Zentral OIDC identity email equal to normalized
server profile.email; absent/different -> deny. This initial linking depends on
our trustworthy unique organizational OIDC email policy; never a JS email.
Store and check exact Zentral issuer+sub+deviceId plus NCuid+vaultUUID+provider
and keyRevision. Email alone never retrieves or rebinds a record. Two phones
remain independent. A fresh Session-SEAL/keyRevision change may require explicit
relink after master password; never silently overwrite or migrate a record.
Provider is HTTPS only, lowercase host, no credentials/query/fragment/default443
or trailing slash, configured server base rather than JS claim.

## Errors and lifecycle

FEATURE_DISABLED, UNSUPPORTED, INVALID_REQUEST, SESSION_LOCKED,
PERSONAL_MODE_REQUIRED, ACCOUNT_MISMATCH, CONTEXT_EXPIRED, CONTEXT_UNAVAILABLE,
NOT_BOUND, KEY_REVISION_CHANGED, ALREADY_BOUND, CANCELLED, STALE_REQUEST,
INTERNAL_ERROR. Unknown errors become INTERNAL_ERROR, never echoed to user.

Frontend ignores unexpected fields/IDs/version/oversized responses, timeout or
obsolete generations. pagehide/unmount, Warden logout/lock/session expiry/account
switch invalidate pending responses. Android independently rechecks the frame,
URL and its session before key release, including after async confirmation.
Keys stay in main-document memory: no console, URL, clipboard, analytics or
browser storage. Native flow disables existing browser-tab key persistence. Native emits missionleben-warden-locked onPause; Warden wipes the in-memory key and clears the view without SSO logout. Enroll/forget frontend timeout60s; native confirmation bounded25s followed by fresh expiry/session checks. Status/unlock timeout20s. The prototype frontend intentionally permits only /apps/nc_bitwarden[/] with no query/fragment; the native path allowlist may be broader but cannot make this frontend accept another page.
Enrollment UI requires a genuine master-password SSO unlock in this document;
existing passkey unlock does not silently authorize enrollment.

## Acceptance boundary

Local tests/build prove source readiness only; no real-handset acceptance,
production session behavior or end-to-end deployment is claimed. A30s context
proves the server account at request time, not continuous global IdP state.
XSS in the expressly trusted Warden origin remains inside the vault-key trust
boundary; this protocol is not an XSS defense.

Primary references reviewed2026-11-03:
https://developer.android.com/reference/androidx/webkit/WebViewCompat
https://developer.android.com/privacy-and-security/risks/insecure-webview-native-bridges
