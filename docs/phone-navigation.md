# Phone categories and internal Back navigation

The phone keeps one global-search input and one category selector above its list,
folder navigation and details. Both use the original VaultList state; Teleport
uses deferred mounting after asynchronous login. Desktop placement is retained.

VaultList alone publishes filtered items and their label. loadVault publishes the
fresh decrypted snapshot without subsequently replacing the filtered view with
all items. This fixes a restored TOTP category displaying every login after sync.
An active global query is labeled Global search (or Search in trash). Explicit
category/folder/collection selection ends that query and opens the selected list.

The visible Back button and browser/native Back use same-document history with
exactly the current URL. Only an opaque document-lifetime key and integer index
are added to history.state, preserving other fields. Item IDs and view frames
exist only in the controller's memory. No password, user key, account ID, query,
filter or native identity is serialized to history, URL or storage by this code.

A list is the root. Details and related details have internal back steps; folder
navigation and an open category menu also return within Warden. Category-menu
state is reported synchronously on activation: relying only on HTML's delayed
toggle event allowed an immediate Back to leave the page before history existed.
Choosing a category returns to the existing list root. Drafts/dialogs retain their
existing explicit close/cancel guards; Back while they are open is repaired and
explained rather than discarding edits. Closing them returns to their underlying
page. Queued navigation during an asynchronous history movement keeps the latest
user selection. Locking discards all private/queued frames and collapses owned
history; rapid relogin waits for that collapse. Desktop mode disables this phone
history. History API failure leaves a visible internal Back fallback.

The existing Android canGoBack/goBack path is unchanged. Its Portal header remains
an explicit application exit. No APK, native bridge, key/grant check, SSO flow,
pilot scope, session lifetime or permission is changed. Same-URL WebView gesture
behavior still requires real handset acceptance after the guarded deployment.

Regression coverage includes sync/refresh category ownership, both deferred
Teleports, synchronous category-menu state, nested details, overlay close/Back
repair, fast selections, lock/relogin, malformed/foreign markers and unavailable
History API. Real-component browser tests use synthetic data and delayed login;
they do not substitute for physical lock/reopen and gesture acceptance.
