# Android-Gegenreview aus dem Warden-Task

03.11.2026, ausschließlich lesend; keine Android-Datei geändert und kein APK
installiert. Gelesener Ausgangscommit `ff72d8b68d53d74b0a44e5843dc68eeb08c5e7e0`
im Arbeitsverzeichnis `work/warden-device-unlock-prototype` des bestehenden
Android-Tasks. Die spätere gezielte Resume-Korrektur wurde erneut gelesen.

Geprüfte Quellen: alle sieben Klassen unter
`app/src/main/java/de/missionleben/portal/warden/`,
`MainViewModel.wardenSessionMaterial`, `SecureSessionVault.sealNewSession/clear`
und die Warden-/Lifecycle-Hooks von `web/PortalBrowserActivity`.

Die gelesenen Guards passen zum vereinbarten GET-Vertrag: feste HTTPS-Adresse
ohne Redirects, frische native Challenge, unabhängiger CookieManager-Kontext,
strikte JSON-/ID-/Formatprüfung, Mainframe/Origin/Seitenpfad, persönliches
freigegebenes Gerät, aktive geschützte Session-DEK und eigene OIDC-Identität.
Nach asynchronen Schritten werden Dokument-/Sessiongeneration erneut geprüft.

Der Wrap-Schlüssel ist HMAC-SHA256 mit eigenem Domainseparator und eindeutig
längenpräfixierter Bindung aus der freigegebenen Session-DEK. AES-GCM bindet
zusätzlich alle Konten-/Geräte-/Provider-/Revisionsfelder als AAD. Persistiert
wird nur der Ciphertext; der Hintergrund-Signaturschlüssel ist nicht die Wurzel.
Getrennte Geräte/Accounts bleiben getrennt, bestehende Slots werden nicht still
überschrieben. Neue Session-SEAL und expliziter Logout entfernen die Wrapper.

Konkreter Befund: `missionleben-warden-resumed` war zunächst versehentlich im
Microphone-Permission-Callback statt in `onResume`. Der Android-Task hat ihn dort
entfernt und nach den tatsächlichen Resume-/Lokalsperreprüfungen ergänzt. Der
Recheck fand genau ein Vorkommen in `onResume`, danach war der Befund geschlossen.
Geprüfter Datei-SHA256:
`959e1e13db34db2bc029460eaed86d192b1d85cf3f3663821d95caec81ed76ec`.

Zum Abschluss dieses Reviews wurde kein weiterer blockierender Befund in den
gelesenen Teilen festgestellt. Das ist eine eingegrenzte Quellprüfung, keine
formale Sicherheitsgarantie und keine Abnahme von WebView/CookieManager,
biometrischem Keystore, echten SSO-Konten oder produktivem Backend auf einem
Handy. Diese gemeinsame Ende-zu-Ende-Abnahme bleibt offen.
