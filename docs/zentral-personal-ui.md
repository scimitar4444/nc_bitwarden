# Personal Zentral pilot: compact vault interface

The native personal-device pilot manages its vault connection in
its own **Warden settings → Personal phone** section. After a master-password
unlock and completed vault loading, a supported, unbound personal phone also
gets a compact one-time setup offer above the vault panes. A successful native
enrollment immediately removes it, even if its subsequent status read fails.
Bound phones, changed bindings, unsupported builds, expired sessions and native
automatic unlock/resume do not mount that setup offer. In particular, native
automatic unlock gains no extra status request. Opening settings reads the current
native status; connection still requires a fresh master-password unlock and
explicit native confirmation. Disconnect retains the existing native consent
and verified-context checks.

Chrome CSV Import is available in Warden settings in both ordinary browsers and
the personal native app. It no longer appears in either vault toolbar. Opening
import closes the settings dialog before showing the existing import dialog;
loading, an expired session or an active vault edit/operation blocks the switch.
No import rights, size limits, duplicate handling, confirmation or encryption
rules change. Only the phone-management decision uses the build-gated native
bridge; server-side UID, provider and authenticated-context checks are unchanged.

A successful enroll/forget acknowledgement describes a committed native change.
The interface keeps that confirmed state if a subsequent status read fails and
offers a separate saved-change/status-check message. It never repeats a mutation
automatically. Only a successful enrollment emits `linked`, which removes the
optional browser-tab key; current in-memory/native keys are unaffected.

The device settings slot is omitted for expired Warden sessions. Closing the
dialog causes its component to ignore late responses. No native key or account
identifier was added to settings or diagnostic output.

Regression coverage in `tests/zentralDeviceSettings.test.mjs` renders the actual
toolbar/dialog template fragments and executes the actual device component
controller with synthetic native replies. It checks normal/native separation,
settings-only import and guarded dialog switching, committed mutation plus failed
status refresh, rejected enrollment, master-password proof, duplicate clicks,
unmount and fresh read-only status on settings entry. It also checks the completed
vault/master-password setup gates, absence of automatic enrollment, cancellation,
already-bound phones and disappearance after a committed connection. These local
checks do not replace a real new-user or two-phone acceptance test.

Each phone keeps its own native local binding. Connecting or disconnecting the
current phone does not replace or remove a second phone's binding. The server
context remains read-only; account creation and first master-password setup
continue through the existing SSO onboarding before any phone enrollment.

The Nextcloud header is owned by the Android container and is not hidden by
Warden's server templates or ordinary-browser CSS. Candidate packaging retains
all previous normal and pilot assets byte-for-byte and selects separate new
normal and personal-pilot entries. No release/version bump is part of this
UI adjustment.
