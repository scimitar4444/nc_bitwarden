# Warden: lokaler Zentral-Prototyp

Stand der abgeschlossenen lokalen Entwicklungsphase: 03.11.2026. Basis `132c63a`, Arbeitsbranch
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

## Anschließend beauftragter Pilot im bestehenden Warden

Der Nutzer hat anschließend das Einspielen in den bestehenden Warden und die
Installation des signierten Test-APK per ADB beauftragt. Dafür wird der Kandidat
eng begrenzt vorbereitet; die tatsächliche Deployment-Abnahme wird separat unter
`outputs/warden-zentral-pilot-20261103` im übergeordneten Arbeitsbereich erfasst.

- Backend zusätzlich nur für exakte Nextcloud-UIDs aus der JSON-Liste
  `zentral_unlock_prototype_users`; fehlende, ungültige oder leere Liste sperrt.
  Der konkrete Pilot enthält ausschließlich die serverseitig ermittelte UID
  des Kontos hinter `c.thiele`.
- Der kanonische Seitenpfad bleibt `/apps/nc_bitwarden/`. Nur erlaubte Benutzer
  mit dem persönlichen `MissionLebenPortal/<version>-warden-prototype`-User-Agent
  erhalten den eigenen Einstieg `nc_bitwarden-zentral-pilot-0fc871ee03a0`.
  Der User-Agent wählt ausschließlich Assets, er gewährt keine Berechtigung.
- Originale Web-/Alt-App-Einstiege und vorhandene Chunks werden bytegleich
  erhalten. Die neue Asset-URL vermeidet den Cache alter 2.8.0-Einstiege.
- Weitere 17 Regressionen prüfen Benutzerfreigabe und Asset-Auswahl; insgesamt
  50 Backend-/Asset-Scope-Fälle sowie die bisherigen Tests erfolgreich.
- Keine Authentik-Gruppen-, Rollen-, Vaultwarden-Kern- oder PRF-Konfigurations-
  änderung. Keine Veröffentlichung und kein OTA. Die gemeinsame Prüfung am
  echten Handy folgt erst nach nachgewiesener Serverbereitstellung.
- Vor einem normalen Paketupdate Pilotflag deaktivieren bzw. den getrennten
  Pilot samt Assets bewusst übernehmen. Die normalen Releasepakete enthalten
  den gesondert bereitgestellten Pilot-Einstieg nicht.

## Lokale Relay-Fortsetzung am 04.11.2026

Die Nextcloud-Erreichbarkeit wurde laut Nutzer wiederhergestellt. Der anschließende
App-Test scheitert am ursprünglichen Browser-SSO-Kontakt zum absichtlich privaten
`pw.mission-leben.de`. Der daraufhin vereinbarte Relay-Kandidat ist ausschließlich
lokal umgesetzt: [Relay-Vertrag](zentral-sso-relay-protocol.md) und
[Android-Quellreview](zentral-sso-relay-android-review.md).

Die ausdrückliche Installationssperre gilt weiterhin. Der bestehende Serverpilot
wird durch lokale Tests/Builds nicht aktualisiert. Der neue separate Einstieg
lautet `nc_bitwarden-zentral-pilot-e43bf20080fe`; alte Pilot- und normale Assets
bleiben für einen später ausdrücklich freigegebenen Pilot erhalten.
