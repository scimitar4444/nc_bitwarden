# Warden: lokaler Zentral-Prototyp

Stand: 03.11.2026. Basis `132c63a`, Arbeitsbranch
`agent/zentral-vault-unlock-prototype`. Version bleibt der unveröffentlichte
2.8.0-Entwicklungsstand. Keine neue Releasefreigabe, kein Push/Release,
keine produktive Warden-Installation oder Konfiguration vorgenommen.

## Umgesetzt

- Separater, standardmäßig abgeschalteter Handyweg. Bestehende externe
  WebAuthn-PRF-Schlüssel bleiben erhalten.
- Einmal normal per SSO anmelden und mit dem tatsächlichen Master-Passwort
  entsperren, anschließend bewusst „Dieses persönliche Handy verbinden“.
  Zentral bestätigt die Verbindung nativ ohne weitere Passwort-/Biometrieabfrage.
- Bestehende Verbindung wird nach SSO automatisch verwendet. Der zurückgegebene
  64-Byte-User-Key wird vor dem Öffnen gegen den MAC und den RSA-Privatschlüssel
  des frisch synchronisierten Profils geprüft. Kein Passwort an Android.
- Zentral prüft das Konto selbst über den authentifizierten HTTPS-Kontext.
  Warden fordert dafür eine eigene aktuelle SSO-Generation mit gebundener
  Nextcloud-UID, einen passenden Provider und einen frischen Vaultwarden-
  Profilabruf. Keine Account-ID oder Mail aus Browser-JSON gilt als Nachweis.
- Keine native Freigabe für klassische Anmeldung, neue/uninitialisierte
  Konten, fehlende Schlüssel, falschen Provider oder gewechselten Benutzer.
- Native Schlüssel werden nicht zusätzlich im Browser gespeichert. Sperren,
  Hintergrundwechsel, Logout und Navigation verwerfen laufende Antworten.
  Native Lock leert Schlüssel und Tresoransicht ohne SSO-Logout; Resume setzt
  ausschließlich die Hinweisanzeige zurück und startet den regulären Ablauf.
- Verspätete Sync-/Entschlüsselungsergebnisse können nach Sperre oder
  Kontowechsel keine alten Daten in die Ansicht zurückschreiben.

## Vertrag und maßgebliche Dateien

Verbindlicher GET-Vertrag: [zentral-vault-unlock-protocol.md](zentral-vault-unlock-protocol.md).

- Backend: `lib/Controller/ZentralUnlockController.php`,
  `lib/Service/ZentralUnlockContextService.php`, SSO-Marker in
  `SsoService.php` und `VaultwardenProxyService.php`.
- Browser: `src/services/zentralUnlock.js`,
  `src/components/ZentralDeviceLink.vue`, `LoginForm.vue`, `App.vue`.
- Regressionen: `tests/zentralUnlock.test.mjs`,
  `tests/zentralAppLifecycle.test.mjs`, `tests/zentral-context.test.php`,
  `tests/zentral-sso-lifecycle.test.php`.

## Lokale Prüfung

114 JavaScript-Tests, 33 Backend-Sicherheitsfälle, 7 zusätzliche SSO-Lifecycle-
Prüffälle und beide bestehenden PHP-SSO-Suiten erfolgreich. L10n-Katalog/Audit,
ESLint, Source-/Built-Preflight einschließlich PHP-Syntax und Standard-Vite-Build
erfolgreich. Zusätzlich eigener Build mit
`VITE_WARDEN_ZENTRAL_UNLOCK_PROTOTYPE=true` erfolgreich. Der abschließende
Standard-Build bleibt ausgeschaltet. Logs/Buildkopien liegen ausschließlich
lokal unter `outputs/warden-zentral-prototype-20261103` im übergeordneten
Arbeitsbereich.

Zusätzlich Composer-Validierung, PHP-Coding-Standard und Psalm unter PHP8.4
erfolgreich. Im sauberen Standard-Build ist der native Bridge-Client vollständig
entfernt; im getrennten ausdrücklich aktivierten Test-Build ist er vorhanden.

Gegenseitiges Quellreview mit dem bestehenden Android-Task durchgeführt. Ein
zunächst falsch platzierter nativer Resume-Hook wurde dort korrigiert und erneut
gelesen. Keine Android-Datei von diesem Warden-Task geändert. Statisches Review
ist keine Handy- oder Ende-zu-Ende-Abnahme.
Details: [Android-Gegenreview](zentral-android-source-review.md).

## Noch gemeinsam zu prüfen

Auf einer abgestimmten Testinstanz mit passender enger HTTPS-Allowlist und einem
Testkonto: erster Master-Passwort-Login/Verbinden, erneutes Öffnen ohne zweite
Biometrie, Lock/Resume ohne Visibilitywechsel, OIDC-/Nextcloud-Kontowechsel,
Schlüsselrotation, Logout/Kaltstart und zwei unabhängig verbundene Handys.
Kein produktives Aktivieren allein aufgrund dieser lokalen Testergebnisse.

Testschalter: Frontend-Buildflag wie oben; serverseitig ausschließlich in der
Testinstanz Appconfig `nc_bitwarden/zentral_unlock_prototype_enabled=yes`.
Ohne beide Schalter bleibt der Weg aus. Keine neuen Vaultwarden-/Authentik-
Endpunkte, Trusted-Device-API, RBAC-Änderungen oder zusätzliche Signaturinfra.
Das anfängliche Mail-Matching setzt eine vertrauenswürdige, eindeutige
organisatorische OIDC-Mailzuordnung voraus; danach gelten alle stabilen Bindungen.

Rückweg vor einem späteren Pilot: Schalter aus, reguläres Paket wiederverwenden.
Keine Datenbankmigration und keine Änderung bestehender PRF-Konfiguration.
