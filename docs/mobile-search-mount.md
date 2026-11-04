# Phone search after asynchronous vault opening

The first mobile UI candidate2d0eb7b was rolled back to3c7013c after a real user reported a missing search and no visible entries. The user confirmed recovery. No vault data or authentication state was reinitialized.

The real lifecycle is: App mounts locked/restoring, container size becomes known, then asynchronous login replaces that branch with the unlocked parent. VaultList mounts while its parent and search target are still detached. Immediate Teleport document.querySelector cannot find the target. The original synthetic preview started already logged in, so width changed only after the connected target existed and missed this ordering.

Reproduced in the real-component local preview with a300ms delayed login: missing search plus Vue Failed to locate Teleport target / Invalid Teleport target on mount. Minimal correction is the existing Vue3.5 Teleport `defer` option, delaying target lookup to the end of the DOM update. Search/filter/SSO/native/grant/session logic stays unchanged.

New client-renderer tests compile the actual search fragment, model querySelector over only the connected DOM, mount a new vault parent asynchronously, open results, and repeat lock/relogin3times. Both tests fail against the same fragment without defer; both pass with it. Full182JS tests and existing PHPSSO/context50/lifecycle7/relay76/l10n/ESLint/3builds/preflights pass. Real-component browser cold starts at320/390/760/1280 all show one search and both synthetic results with no Teleport warnings; phone header hidden, desktop header retained. This is local/synthetic browser evidence, not physical handset acceptance.

Future UI testing must include initially locked mount followed by asynchronous login, not only an already-open fixture. The first archive remains withdrawn; historical static assets may be retained for old desktop clients but must never be selected as current entry. Production rollout requires fresh gates and a new immutable asset pair.

On 2026-11-04 the user confirmed a cold reopen with the corrected search and
visible entries. A separate result-button issue affected large counts: the broad
`span` flex rule also matched the icon wrapper and could squeeze the label into
the arrow. Dedicated label/icon classes now use their own non-shrinking space;
local 320px checks include 1,336 and 50,000 results. The user confirmed the arrow.

CSS-only hiding of the phone logout button was not accepted on the handset.
The correction omits that button from the render tree whenever the existing
phone search target is set. Browser checks find no logout node at 320/390/760px
and retain it at 1280px; the user subsequently confirmed that it is gone on the
phone. The current 187 JavaScript tests and the existing PHP/l10n/lint/preflight
checks pass across all three build variants. No authentication or native
permission checks were changed.
