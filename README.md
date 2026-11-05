# Warden

> Native Bitwarden and Vaultwarden integration for Nextcloud

> Development **2.8.0 (unreleased)** adds Chrome CSV import, persistent phone
> navigation and optional personal-phone access through Zentral 0.26.0 or newer.
> The latest public Nextcloud installation package remains 2.7.2.

The local QR candidate adds optional camera capture through Zentral's separate
TOTP scanner bridge. It keeps the existing personal and organization vault
behavior in browsers and the native app. Only editable own personal login/TOTP
forms can receive a scan, with review and the existing explicit Save action.
The personal-vault restriction is deferred and excluded. See the
[scanner integration contract](docs/zentral-totp-qr.md) for the protocol and
remaining native-device acceptance. This candidate is not a public release.


![Version](https://img.shields.io/badge/Version-2.7.2-blue)
![Nextcloud](https://img.shields.io/badge/Nextcloud-31--35-0082C9?logo=nextcloud&logoColor=white)
![PHP](https://img.shields.io/badge/PHP-8.1+-777BB4?logo=php&logoColor=white)
![License](https://img.shields.io/badge/License-AGPL--3.0-green)

Warden provides access to Bitwarden and Vaultwarden vaults directly inside
Nextcloud.

It supports classic master-password authentication, Vaultwarden TOTP login,
OIDC single sign-on, administrator-controlled WebAuthn-PRF passkey vault
unlock, personal and organization vaults, encrypted attachments, collections,
folders, passkey-aware login entries, SSH keys, password generation, bulk
operations and trash management.

Vault cryptography is performed in the browser. The master password and
decrypted vault contents are not sent to Nextcloud.

Warden is an independent integration and is not an official Bitwarden client.

## Direct Chrome CSV import

In an unlocked Warden vault, open **Settings → Import → Open import**, choose the
original Chrome CSV file, review the password-free preview and select
**Import into personal vault**. On a phone, settings are the gear beside the
category selector. In German: **Warden → Einstellungen → Import öffnen →
CSV-Datei auswählen → Importvorschau prüfen → In persönlichen Tresor importieren**.

The CSV is parsed locally and is never uploaded. Warden sends only encrypted
login entries through its existing authenticated provider API. The first
version imports into the personal vault without assigning folders,
organizations or collections. Existing entries are never overwritten.

Exact website/username/password duplicates are skipped even if their titles or
notes differ. Logins with a different password, or a matching login in the
trash, require manual review. Warden synchronizes the personal vault both for
the preview and immediately before writing. Cancellation waits for the current
entry. Partial failures are reported individually. An uncertain response stops
the batch and leaves a non-secret browser marker; check the vault and explicitly
acknowledge the interrupted import before attempting another preview. Do not
blindly repeat a file after a timeout.

Only Chrome UTF-8 CSV exports (optional BOM, `name,url,username,password` and
optional `note`/`notes`) are supported. File limit: 5 MiB, 5,000 records and
100,000 characters per field. Empty-password rows and unsupported URLs are
reported instead of silently imported. Passkeys and attachments are not migrated.
Keep exported CSV files on the personal U: drive only as long as needed, never
send them by email, and delete unencrypted copies after validating the result.

Warden reloads saved entries. Synchronize the same account in the Bitwarden
extension to see them there. Validate the imported entries before deleting the
CSV. Automated tests use synthetic credentials and do not establish behavior
for every website or browser-extension autofill configuration.

## Prepared for 2.8.0

- Import Chrome CSV passwords through Warden settings, with a preview and explicit confirmation.
- Keep phone search, categories, settings and a visible Back control reachable while navigating the vault.
- Read long entry names without action buttons taking their space; narrow detail panes put actions below the title.
- Connect an eligible personal phone once through Zentral, with independent native identity, device and application-access checks.
- Show older Zentral apps a clear update page before Warden login starts. Unsupported phone profiles and WebView capabilities have separate explanations.
- Load the German catalog from the current vault build so cached older translations cannot leave new controls in English.

The installable archive includes all web and native production assets. It needs no npm build on the Nextcloud server.
For the complete list, see `CHANGELOG.md`.

## Optional Zentral phone access

Browser and desktop access remain available without the Android app. The optional
native integration requires Zentral **0.26.0 / build 111** or newer, a compatible
WebView and a personally assigned employee-phone registration. App version and
profile markers select presentation only; they never grant account access.
Native key release retains the personal profile, secure device/session binding,
provider/account/key checks and both current application-access grants. Shared
accounts keep their existing browser rights and do not gain a personal native key.

The native context and relay are disabled by default on the Nextcloud server.
For the matching Mission Leben deployment, an administrator can enable the
existing authorized-user feature with `zentral_unlock_enabled=yes` and
`zentral_sso_relay_enabled=yes` in Warden app configuration. This creates no IAM
role or group and does not replace SSO ownership checks. The existing prototype
flag and explicit UID list remain separate for the old controlled test client.

Older app versions show a server-rendered update notice without starting a vault
login. An update link is shown only if `zentral_update_download_enabled=yes` and
`zentral_update_download_url` equals the fixed, publicly verified 0.26.0 APK URL.
Unsupported current phone profiles or WebViews get an explanation instead of a
repeated update prompt. Native deployment details are in
`docs/zentral-sso-relay-protocol.md` and `docs/zentral-startup-resume.md`.

## Supported providers

Warden can connect to:

- Bitwarden Cloud US at `bitwarden.com`
- Bitwarden Cloud EU at `bitwarden.eu`
- Self-hosted Vaultwarden instances
- Compatible self-hosted Bitwarden instances

Self-hosted servers must provide a valid HTTPS endpoint using a DNS hostname
that is reachable from the Nextcloud server. Literal IP addresses and
hostnames ending in `.local`, `.internal`, `.lan`, `.corp` or `.home` are
rejected.

## Features

### Authentication

- Classic email and master-password login
- Vaultwarden TOTP two-step login
- OIDC single sign-on for self-hosted Vaultwarden servers
- Optional SSO-only operation
- First-login master-password setup for SSO accounts when required
- Administrator-controlled passkey vault unlock after SSO
- WebAuthn-PRF hardware security-key enrollment
- Security-key replacement and removal
- Master-password fallback and recovery
- Tab-scoped vault unlock
- Provider configuration by administrators
- Optional per-user provider overrides

### Vault items

Warden supports the following Bitwarden item types:

- Login
- Secure note
- Card
- Identity
- SSH key

Login entries support:

- Username and password
- Direct password and current TOTP quick-copy actions
- Multiple URLs
- TOTP secrets and live codes
- Password history
- Display, preservation and removal of stored passkey credential metadata
- Custom text, hidden, boolean and linked fields

SSH keys can be displayed, edited and generated in the browser.

### Personal and organization vaults

- Personal vault items
- Personal folders
- Organization vaults
- Organization collections
- Collection creation, editing and deletion
- Organization-key decryption using RSA-OAEP
- Moving personal entries into organization collections
- Client-side re-encryption during ownership transfers
- Preservation of attachments, passkeys and custom fields during transfers

### Attachments

- Encrypted attachment upload for providers using the direct upload flow
- Encrypted attachment download
- Attachment deletion
- Configurable server-side attachment size limit, capped at 50 MiB while
  transfers require full buffering
- Client-side attachment encryption and decryption

### Navigation and management

- Three-column Nextcloud interface
- Resizable navigation and item columns with saved per-user widths
- Personal and organization navigation
- Folder and collection counters
- Global full-text search independent of the selected category, folder or
  collection
- Search scopes for personal items, organization items or both vault areas
- Search across names, usernames, URLs, notes, non-hidden custom fields,
  identity metadata, SSH public metadata and attachment names
- Favorites with a directly accessible item-row toggle
- TOTP category
- SSH-key category
- Trash view
- Restore from trash
- Permanent deletion
- Drag-and-drop
- Multiple selection
- Bulk folder and collection operations
- Bulk transfer from personal vaults to organizations
- Inline note editing
- Manual vault refresh while preserving navigation, filters and selection

Search deliberately excludes passwords, TOTP secrets, SSH private keys and
hidden custom-field values.

### Password tools

- Browser-side password generator
- Browser-side passphrase generator
- Configurable length and character groups
- German and English passphrase word lists
- Basic password strength indication
- Password age indication with fallback estimation for legacy entries
- Reused-password detection
- HTTP URL warning
- Storage of the five most recently replaced passwords

### Preferences

Administrators can configure:

- Default provider
- Self-hosted provider URL
- Whether users may override the provider
- Login and SSO behavior
- Browser-tab unlock policy
- Whether passkey-based vault unlock is available
- Maximum attachment size
- Organization notices and support information

Users can configure, where permitted:

- Provider selection
- Initial navigation category
- Navigation expansion behavior
- Default target vault and collection
- Default item type
- Password-generator defaults
- Passphrase-generator defaults
- Whether Warden stays unlocked in the current browser tab, when permitted

## Security model

Warden separates browser-side cryptography from the Nextcloud API proxy.

```text
Browser                         Nextcloud                     Provider
   │                                │                            │
   │  Authentication request        │                            │
   ├───────────────────────────────▶│───────────────────────────▶│
   │                                │                            │
   │                                │◀──── Encrypted data ─────-─│
   │◀──── Encrypted vault data ─────│                            │
   │                                │                            │
   │  Key derivation, verification, encryption and decryption    │
   │  take place in the browser.                                 │
   │                                │                            │
   │  Plaintext vault contents remain in the browser.            │
```

The implementation includes:

- PBKDF2 and Argon2id key derivation
- HKDF key expansion
- AES-CBC encryption and decryption
- HMAC-SHA256 authentication
- RSA-OAEP organization-key decryption
- Client-side cipher re-encryption
- Client-side attachment encryption and decryption
- WebAuthn PRF and HKDF-SHA256 key derivation for passkey unlock
- AES-256-GCM wrapping of the Vaultwarden user key
- Provider access tokens stored in the server-side PHP session

The master password itself is not sent to the Nextcloud server. Classic login
uses values derived from the master password as required by the Bitwarden
protocol.

### Browser memory

JavaScript strings and cryptographic values cannot be guaranteed to be
securely erased from browser memory. This limitation applies to browser-based
password managers in general.

When tab-scoped unlock is enabled, Warden stores the decrypted user encryption
and MAC keys as Base64 values in the browser tab's `sessionStorage`. This
survives page reloads in the same tab but is removed when Warden logs out or
the tab session ends. Scripts running in the same Nextcloud origin could access
that storage, so the security of the complete Nextcloud origin is relevant.

Tab-scoped unlock does not store a local copy of vault items and is not an
offline cache. Warden does not currently offer persistent local vault storage.

### Clipboard behavior

Warden copies values only after a direct user action.

Warden does not offer automatic delayed clearing of the system clipboard.
Browser clipboard APIs commonly require a focused document and a direct user
action. A background timer therefore cannot guarantee that copied data will be
removed, which would make such a security option unreliable and misleading.

Users should treat copied passwords, TOTP codes and private keys as sensitive
clipboard data.

### No offline cache

Warden does not maintain a persistent offline copy of the decrypted vault.
There is currently no user option to store vault contents locally for offline
access.

A future local or offline cache would require a separate security design,
encryption at rest, explicit user opt-in, an administrator policy and a
reliable way to remove all locally stored vault data.

## Authentication modes

### Classic login

Classic login requires the account email address and master password.

When TOTP is enabled on a Vaultwarden account, Warden requests the current
authenticator code after the password has been verified.

Other interactive two-step methods, such as WebAuthn or hardware security
keys, are not currently handled by Warden's classic login form.

### OIDC single sign-on

For self-hosted Vaultwarden servers configured with OIDC SSO, Warden can
start and complete the provider login directly from Nextcloud. Warden does not
currently implement SSO for Bitwarden Cloud or generic self-hosted Bitwarden
servers.

SSO authenticates the user but does not bypass vault encryption. A master
password is required to initialize the encrypted vault and remains available
as the recovery method. When an administrator enables passkey unlock and a
compatible WebAuthn-PRF security key has been enrolled, Warden can use that
security key to unlock the vault following successful SSO.

When the server reports that an SSO account does not yet have a master
password, Warden can guide the user through the initial setup.

An administrator may configure SSO-only operation to prevent use of the
classic login form inside Warden. In this mode Warden starts the initial SSO
flow automatically. This does not disable classic authentication on the
Vaultwarden server itself or in other Bitwarden-compatible clients.

#### Vaultwarden reverse-proxy callback bridge

When Warden uses Vaultwarden OIDC single sign-on, Vaultwarden redirects web
clients through its own `/sso-connector.html` endpoint.

The Vaultwarden reverse proxy must forward callback requests whose `state`
starts with `warden_nc.` to the Warden callback in Nextcloud. Other
Vaultwarden and Bitwarden client requests must continue to use the original
Vaultwarden connector.

Example for Nginx:

```nginx
location = /sso-connector.html {
    if ($arg_state ~ "^warden_nc\.") {
        return 302 "https://cloud.example.com/index.php/apps/nc_bitwarden/sso/callback?code=$arg_code&state=$arg_state";
    }

    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

### Passkey vault unlock

Passkey vault unlock is currently available after Vaultwarden OIDC SSO and is
disabled by default. An administrator must enable it in the Warden
administration settings before users can test, enroll or use a security key.

The browser and security key must support WebAuthn PRF and user verification,
normally through a FIDO2 PIN and physical touch.

During enrollment, Warden wraps the decrypted 64-byte Vaultwarden user key
with an AES-256-GCM key derived locally from the WebAuthn PRF result using
HKDF-SHA256. The PRF result, plaintext user key and master password are not
stored by the Nextcloud server.

The server stores the credential identifier, random derivation metadata,
account binding and encrypted user key. Disabling the administrator policy
prevents enrollment and unlock but preserves the encrypted configuration.
Re-enabling the policy restores access to the existing configuration.

Classic login still requires the master password because Vaultwarden does not
currently provide Warden with a native passkey-only classic authentication
flow.

### Native passkey login

Native passkey-based login to Warden is distinct from passkey-based vault
unlock and is not currently available.

Warden can implement a native passkey login cleanly only when a future
Vaultwarden version provides a compatible and stable passkey authentication
flow for third-party clients. Until then, Vaultwarden OIDC SSO authenticates
the user and Warden's WebAuthn-PRF integration unlocks the encrypted vault.

## Requirements

| Component | Requirement |
|---|---|
| Nextcloud | 31, 32, 33, 34 or 35 |
| PHP | 8.1 or newer |
| Browser | Current browser with Web Crypto; WebAuthn PRF is required for passkey vault unlock |
| HTTPS | Required for production operation |
| Node.js | Required only when building from source |
| npm | Required only when building from source |

## Installation

### Install a release package

Extract the application into the Nextcloud application directory:

```bash
cd /var/www/html/custom_apps
tar -xzf nc_bitwarden-2.7.2.tar.gz
chown -R www-data:www-data nc_bitwarden
```

Enable the application:

```bash
sudo -u www-data php /var/www/html/occ app:enable nc_bitwarden
```

### Install from source

```bash
cd /var/www/html/custom_apps

git clone \
  https://github.com/scimitar4444/nc_bitwarden.git

cd nc_bitwarden

npm ci
npm run build:release

sudo -u www-data php /var/www/html/occ app:enable nc_bitwarden
```

The release build produces both separate web/native asset sets and the installable
`build/nc_bitwarden-2.8.0.tar.gz`, checksum and file manifest. The generated `js/`
and `css/` directories are required for operation. `npm run build` alone is a
development build; use `npm run build:release` for installation.

## Upgrade

Replace the application files with the new version and rebuild the frontend
when installing from source:

```bash
cd /var/www/html/custom_apps/nc_bitwarden

npm ci
npm run build:release
```

Then run the Nextcloud upgrade process:

```bash
sudo -u www-data php /var/www/html/occ upgrade
```

Nextcloud stores the installed application version separately. Running
`occ upgrade` is therefore required after changing the version in
`appinfo/info.xml`.

## Configuration

### Administrator settings

Open:

```text
Nextcloud
└── Administration settings
    └── Warden
```

Select one of the supported providers:

- Bitwarden Cloud US
- Bitwarden Cloud EU
- Self-hosted Vaultwarden or Bitwarden

For a self-hosted provider, enter only the base URL:

```text
https://vault.example.com
```

Do not add `/api`, `/identity` or another API path.

The administrator can enforce this provider for all users or allow individual
provider overrides.

### Personal settings

When provider overrides are permitted, users can select their own provider
under:

```text
Nextcloud
└── Personal settings
    └── Warden server
```

Additional vault and generator preferences are available from the settings
dialog inside Warden.

## Self-hosted server restrictions

Warden accepts only HTTPS base URLs with a hostname. Literal IP addresses and
common private hostname suffixes are rejected. Server-side provider requests
do not follow HTTP redirects.

Administrator-defined inherited provider endpoints may use trusted internal
DNS. User-selected self-hosted providers must resolve only to public,
non-reserved addresses.

The Nextcloud setting `allow_local_remote_servers` does not override Warden's
own provider validation. A self-hosted provider should use a valid DNS hostname
and a certificate trusted by the operating system and PHP environment used by
Nextcloud.

Attachment download URLs returned by a provider must use HTTPS and must not
redirect. The configured provider hostname and HTTPS port are permitted. A
different endpoint, such as an external object-storage service, must resolve
only to public, non-reserved addresses.

### Private certificate authorities

The CA that signed the provider certificate must be trusted by the operating
system and PHP environment used by Nextcloud.

Do not disable TLS certificate verification.
## Nextcloud AIO

Use the installable release archive instead of copying a development checkout
or `node_modules` into the Nextcloud container.

Example:

```bash
docker cp \
  nc_bitwarden-2.7.2.tar.gz \
  nextcloud-aio-nextcloud:/tmp/

docker exec \
  --user root \
  nextcloud-aio-nextcloud \
  sh -c '
    cd /var/www/html/custom_apps &&
    rm -rf nc_bitwarden &&
    tar -xzf /tmp/nc_bitwarden-2.7.2.tar.gz &&
    chown -R www-data:www-data nc_bitwarden
  '

docker exec \
  --user www-data \
  nextcloud-aio-nextcloud \
  php /var/www/html/occ app:enable nc_bitwarden

docker exec \
  --user www-data \
  nextcloud-aio-nextcloud \
  php /var/www/html/occ upgrade
```

Container names may differ between installations.
## Development

Install dependencies:

```bash
npm ci
```

Start the watch build:

```bash
npm run dev
```

Run ESLint:

```bash
npm run lint
```

Create a production build:

```bash
npm run build:release
```

### Main directories

```text
appinfo/       Nextcloud metadata and routes
lib/           PHP controllers, services and settings
src/           Vue components and browser-side services
templates/     Nextcloud PHP templates
l10n/          Application translations
js/            Generated JavaScript
css/           Generated stylesheets
```

Do not edit generated files in `js/` or `css/` directly.

## Current limitations

Warden does not currently provide:

- Browser autofill
- Bitwarden Send
- Persistent offline vault access or a user-selectable local vault cache
- WebAuthn or hardware-key handling in the classic two-step login form
- Native passkey-based login to Warden, which depends on compatible support in
  a future Vaultwarden version
- Guaranteed delayed clearing of the operating-system clipboard, because
  browser clipboard restrictions make it unreliable
- Attachment uploads requiring an external or indirect upload flow
- Private IP addresses and common private hostname suffixes for self-hosted providers

Stored passkey credentials in vault entries, native passkey login and
WebAuthn-PRF vault unlock are three separate features. Passkey-based vault
unlock following Vaultwarden OIDC SSO is supported by Warden.

## Release checks

Before publishing a release:

```bash
npm run lint
npm run build:release

find appinfo lib \
  -type f \
  -name '*.php' \
  -print0 \
  | xargs -0 -n1 php -l
```

The application version must match in:

- `appinfo/info.xml`
- `package.json`
- `package-lock.json`

## License

Warden is licensed under the
[GNU Affero General Public License v3.0](LICENSE).

## Credits

Warden is maintained by **Christian Thiele**.

The original Nextcloud application was created by **Philipp Tannich** and was
subsequently extended and modernized by Christian Thiele.

Related projects:

- [Bitwarden](https://bitwarden.com)
- [Vaultwarden](https://github.com/dani-garcia/vaultwarden)
- [Nextcloud](https://nextcloud.com)
- [@noble/hashes](https://github.com/paulmillr/noble-hashes)
