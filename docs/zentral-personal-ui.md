# Personal Zentral pilot: compact vault interface

The native personal-device pilot manages its vault connection in
**Warden settings → Security → Personal phone**. The unlocked vault no longer
mounts a permanent device-connection card. Opening settings reads the current
native status; connection still requires a fresh master-password unlock and
explicit native confirmation. Disconnect retains the existing native consent
and verified-context checks.

The personal native app does not show Chrome CSV Import in the main toolbar and
does not mount an already-open import dialog. This is an interface choice, not
an authorization rule. Ordinary browsers retain the existing Import action.
Both UI decisions use the existing build-gated native bridge availability;
server-side UID, provider and authenticated-context checks remain unchanged.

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
stale import dialogs, settings-only placement, committed mutation plus failed
status refresh, rejected enrollment, master-password proof, duplicate clicks,
unmount and fresh read-only status on settings entry. These local checks do not
replace real handset acceptance.

The Nextcloud header is owned by the Android container and is not hidden by
Warden's server templates or ordinary-browser CSS. Candidate packaging retains
all previous normal and pilot assets byte-for-byte and selects only a new pilot
entry. No release/version bump is part of this private UI adjustment.
