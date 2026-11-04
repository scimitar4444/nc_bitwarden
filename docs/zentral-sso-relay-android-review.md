# Android relay review — source only, 2026-11-04

Read-only review of Android commit `f86cb92af4dd01180f114905e367c2f6c3c57da0`,
delta from `d06f11d2bad52e276937839b3bffd6b5f672512b`. No Android source changed
by this Warden task. The source review found no blocking issue in this delta.

- `WardenSsoRelayPolicy`: typed PostCallback contains only a bounded encoded form,
  diagnostic representation redacts it; fixed target, strict fields/issuer,
  main-frame GET only, unsafe origins/ports/paths/controls rejected.
- `BrowserClient.shouldOverrideUrlLoading` supplies actual method/main-frame
  metadata to `handleNavigation`. Eligible callback is handled before generic
  navigation, external intents or normal authorization-return handling.
- The accepted action directly invokes `webView.postUrl` with the fixed NC target
  and UTF-8 form bytes. Headers, cookies and arbitrary URLs are not transferred.
- Foreground/resumed, window focus, interactive screen and protected/trusted
  unlocked context remain prerequisites. Legacy callbacks with no known method
  fail closed. Bridge generation/confirmation are invalidated before navigation.
- Additional request and page-start provider blockers prevent fallback requests
  from this personal Warden prototype; normal builds/other app content retain
  their original behavior.
- The relay marker/capability requires the prototype flag, personal mode, app
  content and the initial canonical Warden URL without query/fragment. Other
  native contexts announce relay version 0. Existing key/context verification
  and independent account binding remain unchanged.

The Android task reports 523 debug plus 483 release tests, lint and signed builds
passed for its final local candidate. These were not rerun by this source review.
Neither source review nor synthetic tests prove actual WebView SameSite cookie
delivery, Authentik return, biometric unlock or vault binding on the TCL. Those
checks remain explicitly pending a separately authorized installation.
