# Private Warden SSO relay — agreed protocol 1

Local candidate, 2026-11-04. **No installation, rollout, public release or OTA is
authorized by resuming development. The existing pilot remains untouched.**
This protocol complements the existing device-unlock protocol without changing
the key format, native account verification or cryptographic unlock checks.

## Scope and capability

- Original authenticated Nextcloud account must appear exactly in the existing
  `zentral_unlock_prototype_users` JSON list and the prototype flag must be on.
- New `zentral_sso_relay_enabled=yes` is additionally required; absent means off.
- Only personal `MissionLebenPortal/<version>-warden-prototype` plus
  `MissionLebenWardenRelay/1` selects this feature. UA selects compatibility;
  authenticated NC session/UID, provider permission, state and PKCE authorize it.
- Native capability is `{supported:true,ssoRelayVersion:1}` only in the actual
  personal prototype opened initially at canonical `/apps/nc_bitwarden[/]` with
  no query/fragment. Other native contexts announce 0; old responses may omit it.
  Warden accepts this optional extension but requires 1 before starting app SSO.
- Old/ineligible apps fail closed with an update hint instead of navigating to
  the private provider. All native auto/manual/retry actions stay in the same tab.
  Ordinary internal browser/popup SSO keeps the existing flow.
- Native reauthentication first asks whether to discard unsaved changes before
  any login fields/status/policy are reset, capability call, backend start or
  navigation. Cancel/closed dialog preserves these values and the editor page.
  Lock/unmount invalidates late confirmation. An in-flight guard covers the full
  confirmation/capability/start phase, allowing only one start per bridge client;
  cancellation or failure releases it for a fresh attempt.

## Fixed flow

1. Frontend confirms native capability and unchanged document generation, then
   authenticated/CSRF-protected `POST /apps/nc_bitwarden/sso/start` sends JSON
   `{ssoRelayVersion:1}`. Start returns `{url:<real Authentik URL>,ssoRelayVersion:1}`.
2. NC creates the original Warden state and PKCE verifier. It calls only
   `https://pw.mission-leben.de/identity/connect/authorize` internally, with verified
   TLS and redirect following disabled. The original web-client redirect URI is
   `https://pw.mission-leben.de/sso-connector.html`.
3. NC retains only the exact `VW_SSO_BINDING` cookie in its server session. The
   cookie must be canonical 32-byte base64url, Secure/HttpOnly/SameSite=Lax,
   `/identity/connect/`, no foreign domain, Max-Age 1..600. Its actual shorter
   lifetime is retained; total flow lifetime never exceeds 600 seconds.
4. The only browser destination returned is exactly
   `https://id.mission-leben.de/application/o/authorize/`. NC validates single-valued
   parameters, code response, nonce, OpenID scope, standard-base64 original state,
   unchanged private OIDC redirect URI and any supplied PKCE challenge/method.
   Response mode is query (explicit or code-flow default), never form_post.
5. After Authentik authenticates normally, native intercepts **before networking**
   the main-frame GET to
   `https://pw.mission-leben.de/identity/connect/oidc-signin`.
   The original OIDC redirect URI and all vendor token/nonce/issuer/signature
   verification remain intact. No identity is trusted from client JSON or JWT hints.
6. Native uses only `WebView.postUrl` to the fixed authenticated NC endpoint:
   `https://nextcloud.mission-leben.de/apps/nc_bitwarden/sso/relay/callback`.
   No copied headers/cookies, caller-selected target or code/state in an NC URL.
7. NC validates the current session, UID, permissions, provider, unexpired current
   Warden flow and exact stored OIDC state. `UseSession` serializes the claim;
   the relay record is removed **before** external work, preventing replay.
8. NC internally calls the fixed private OIDC callback with code/state and only
   its server-held binding cookie. The only allowed redirect is the original
   `/sso-connector.html`; code must equal input, state the original Warden state,
   scope `api offline_access`, issuer `https://pw.mission-leben.de`.
   NC never follows or fetches the connector page.
9. Existing `SsoService.complete` performs the existing PKCE token exchange,
   token/profile/account-state validation and SSO markers. TOTP keeps the original
   pending verifier/code; uninitialized accounts keep mandatory onboarding.
10. Response is 303 to canonical NC Warden `?sso=complete|twofactor|error`.
    Existing frontend consumes/removes this status before native key operations.

## Native POST fields and failure handling

Content type `application/x-www-form-urlencoded`, optionally `charset=UTF-8`.
Raw request body maximum 8192 bytes, read with an 8193-byte bound. No query fields.

| Field | Rule |
| --- | --- |
| `code` | 1..2048 printable ASCII, no spaces/controls; success only |
| `state` | 1..512 ASCII without spaces/controls; exact stored standard-base64 value |
| `error` | `[A-Za-z0-9_]{1,128}`; mutually exclusive with code |
| `error_description` | Optional only with error, maximum 512 printable characters; ignored, never logged or reflected |
| `iss` | Optional, exactly `https://id.mission-leben.de/application/o/vaultwarden/` |

No duplicate/unknown/array-valued fields, malformed percent escapes, invalid UTF-8,
controls, fragments, userinfo, altered ports/paths or freely chosen URLs. Exactly
one of success `code+state` or cancellation `error+state` is required. Valid error
consumes/cancels the flow without another provider request. Malformed requests
cannot claim a different user's pending flow. Upstream failures require a new
login; no automatic code replay. Normal NC requesttoken protection remains on start
and existing APIs; only this state-protected OAuth callback is exempt.

No raw callback URL/body, cookies, codes, verifier, token or upstream exception is
logged by the new path. Responses use no-store; callback also no-referrer/nosniff.
The native policy additionally blocks all other provider navigation/resources
within this explicit pilot. There is no general HTTP, header or cookie proxy.

## Source basis and acceptance limits

Inspected official Vaultwarden tag 1.37.4: `src/api/identity.rs:1189–1326` implements
binding cookie and callback; `:1257–1261` emits the same incoming code, decoded
state, SSO scope and CONFIG.domain as issuer. `src/auth.rs` defines the exact scope
as `api offline_access`; `src/sso_client.rs:184–212` constructs base64 state/nonce
and retains the original client challenge; token verification remains vendor code.
This is source/protocol evidence, not a fresh binary or live SSO acceptance.

Tests exercise the actual Warden SsoService with synthetic provider responses,
including token verifier, TOTP, new-account onboarding, error/replay/expiry/scope
failures and old-client/browser compatibility. Real WebView postUrl SameSite/NC
session-cookie behavior and the complete handset flow remain unverified until
the user explicitly permits installation and then performs the handset test.

## Package and future rollout

The local candidate uses `nc_bitwarden-zentral-pilot-e43bf20080fe.mjs/.css`;
the deployed `0fc871ee03a0` entry and ordinary main/settings/admin assets must
remain byte-identical. Version stays unreleased 2.8.0. A future permitted rollout
must first freshly verify live files/flags after the outage, back them up, prepare
a cache-aware rollback and then enable only the existing single-account cohort.
The extra relay flag must remain off until the matching new backend and native
callback implementation are deliberately activated. No public pw endpoint or
Vaultwarden/Authentik core, role, policy or flow change is part of this candidate.
