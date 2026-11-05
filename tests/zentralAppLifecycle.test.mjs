import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { decryptCipher, decryptEncString, encryptString, generateUserSymmetricKey } from '../src/services/crypto.js'
import { mapSettledWithConcurrency } from '../src/utils/concurrency.js'
import { personalSync } from '../src/utils/vaultScope.js'
import { eraseZentralKey } from '../src/services/zentralUnlock.js'

// Execute the real App controller functions against synthetic provider data.
// This exercises state publication and races without a Nextcloud/phone session.
const source = readFileSync(new URL('../src/App.vue', import.meta.url), 'utf8')
function controller(start, end, dependencies) {
  const code = source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)))
  return Function(...Object.keys(dependencies), `"use strict"; return (${code});`)(...Object.values(dependencies))
}
const ref = value => ({ value })
function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

function loadFixture(readSync, personalOnly = false) {
  const state = {
    userKey: ref(generateUserSymmetricKey()), vaultRevision: ref(1), isLoggedIn: ref(true), loading: ref(false),
    vaultProfile: ref({}), organizations: ref([]), organizationKeys: ref({}), folders: ref([]),
    collections: ref([]), items: ref([]), restoreSelectedItemPending: ref(false),
    visibleItems: ref([]), activeFilterLabel: ref(''),
  }
  const load = controller('async function loadVault(', '\nfunction resetVaultState()', {
    ...state, personalOnly, personalSync, VaultwardenApi: { sync: readSync }, toPascal: value => value,
    decryptEncString, decryptCipher, mapSettledWithConcurrency,
    CIPHER_DECRYPT_CONCURRENCY: 16, canCreateCollectionsForOrg: () => false,
    decorateCollection: value => value, restoreSelectedItemFromStorage() {},
    t: (_, text) => text, console: { info() {}, warn() {}, error() {} },
  })
  return { state, load }
}

test('normal vault load still decrypts and publishes a complete snapshot without overruling the child view filter', async () => {
  let sync
  const f = loadFixture(async () => sync)
  const key = f.state.userKey.value
  // The child owns the filtered view. Its reactive publication is exercised
  // separately in vaultFilterRestore; this controller fixture uses plain refs.
  f.state.activeFilterLabel.value = 'Existing child filter'
  sync = { Profile: { Id: 'synthetic-user', Organizations: [] },
    Folders: [{ Id: 'folder', Name: await encryptString('Example folder', key.encKey, key.macKey) }],
    Ciphers: [{ Id: 'cipher', Type: 1, Name: await encryptString('Example login', key.encKey, key.macKey), Login: {} }],
  }
  assert.equal(await f.load(), true)
  assert.equal(f.state.folders.value[0].name, 'Example folder')
  assert.equal(f.state.items.value[0].name, 'Example login')
  assert.equal(f.state.visibleItems.value.length, 0)
  assert.equal(f.state.activeFilterLabel.value, 'Existing child filter')
  assert.equal(f.state.loading.value, false)
})

test('a validated initial native sync is consumed without a second provider sync request', async () => {
  const f = loadFixture(async () => { throw Error('Must reuse initial sync') }, true)
  assert.equal(await f.load({ Profile: { Id: 'synthetic-native-user', Organizations: [] }, Folders: [], Ciphers: [] }), true)
  assert.equal(f.state.vaultProfile.value.Id, 'synthetic-native-user')
  assert.equal(f.state.loading.value, false)
})

test('native loading rejects org data before key/cipher decryption, even with an old full sync response', async () => {
  const f = loadFixture(async () => { throw Error('Must reuse initial sync') }, true)
  const key = f.state.userKey.value
  const own = { Id: 'own', OrganizationId: null, Type: 1,
    Name: await encryptString('Own login', key.encKey, key.macKey), Login: {} }
  const org = { Id: 'org', OrganizationId: 'shared-org', Type: 1, Name: 'invalid-org-cipher' }
  assert.equal(await f.load({ Profile: { Id: 'me', PrivateKey: 'must-not-decrypt-org-key',
    Organizations: [{ Id: 'shared-org', Key: 'must-not-decrypt-org-key' }] },
    Collections: [{ Id: 'collection', OrganizationId: 'shared-org' }], Ciphers: [own, org] }), true)
  assert.deepEqual(f.state.items.value.map(item => item.id), ['own'])
  assert.equal(f.state.items.value[0].name, 'Own login')
  assert.deepEqual(f.state.organizations.value, [])
  assert.deepEqual(f.state.organizationKeys.value, {})
  assert.deepEqual(f.state.collections.value, [])
})

for (const action of ['lock', 'account-switch']) {
  test(`a delayed sync cannot restore data after ${action}`, async () => {
    const waiting = deferred()
    const f = loadFixture(() => waiting.promise)
    const pending = f.load()
    f.state.vaultRevision.value++
    f.state.userKey.value = action === 'lock' ? null : generateUserSymmetricKey()
    f.state.isLoggedIn.value = action !== 'lock'
    f.state.items.value = [{ id: 'new-state' }]
    f.state.loading.value = action !== 'lock'
    waiting.resolve({ Profile: { Id: 'obsolete' }, Folders: [], Ciphers: [] })
    assert.equal(await pending, false)
    assert.deepEqual(f.state.items.value, [{ id: 'new-state' }])
    assert.deepEqual(f.state.vaultProfile.value, {})
    assert.equal(f.state.loading.value, action !== 'lock')
  })
}

function loginFixture(native = true, settings = async () => {}) {
  const state = { userKey: ref(null), nativeVaultLocked: ref(false), nativeKeyInMemory: ref(false),
    masterPasswordForPhone: ref(false), restoreSelectedItemPending: ref(false),
    vaultRevision: ref(0), isLoggedIn: ref(false), sessionExpired: ref(false) }
  const calls = { saves: 0, clears: 0, loads: 0 }
  const client = native ? { available: true, generation: 0 } : null
  const login = controller('async function onLoggedIn(', '\nfunction handleWardenSessionExpired()', {
    ...state, zentralClient: client, document: { visibilityState: 'visible' },
    loadOrganizationNoticeSettings: settings, eraseZentralKey,
    saveSessionKey() { calls.saves++ }, clearSessionKey() { calls.clears++ },
    async loadVault() { calls.loads++; return true }, resetVaultState() { throw Error('Unexpected reset') },
  })
  return { state, client, calls, login }
}

test('native master-password and phone unlock never persist a browser-tab key', async () => {
  for (const method of ['master-password', 'zentral']) {
    const f = loginFixture()
    await f.login({ masterKey: generateUserSymmetricKey(), keepUnlocked: true, unlockMethod: method })
    assert.equal(f.calls.saves, 0)
    assert.equal(f.calls.clears, 1)
    assert.equal(f.state.masterPasswordForPhone.value, method === 'master-password')
    assert.equal(f.state.isLoggedIn.value, true)
  }
})

test('ordinary browser key-persistence preference is preserved', async () => {
  const f = loginFixture(false)
  await f.login({ masterKey: generateUserSymmetricKey(), keepUnlocked: true })
  assert.equal(f.calls.saves, 1)
  assert.equal(f.calls.clears, 0)
})

test('reauthentication in a native session cannot restore browser persistence or an old password proof', async () => {
  const state = { userKey: ref(null), nativeKeyInMemory: ref(true), masterPasswordForPhone: ref(true),
    sessionExpired: ref(true), showSessionRenewal: ref(true), items: ref([{ id: 'existing' }]), showForm: ref(false) }
  let saves = 0
  const restore = controller('async function onSessionRestored(', '\nasync function loadVault(', {
    ...state, zentralClient: { available: true }, saveSessionKey() { saves++ },
    clearSessionKey() {}, loadVault() { throw Error('No sync needed') }, resetVaultState() {},
  })
  await restore({ masterKey: generateUserSymmetricKey(), keepUnlocked: true })
  assert.equal(saves, 0)
  assert.equal(state.masterPasswordForPhone.value, false)
  assert.equal(state.sessionExpired.value, false)
})

test('lock during login preparation wipes candidate key and never opens vault', async () => {
  const waiting = deferred()
  const f = loginFixture(true, () => waiting.promise)
  const key = generateUserSymmetricKey()
  const pending = f.login({ masterKey: key, unlockMethod: 'zentral' })
  f.client.generation++
  waiting.resolve()
  await pending
  assert.equal(f.state.isLoggedIn.value, false)
  assert.equal(f.calls.loads, 0)
  assert.equal(new Uint8Array(key.encKey).some(Boolean), false)
})

test('native lock and resume work without a DOM visibility change; resume releases no key', () => {
  const state = { userKey: ref(generateUserSymmetricKey()), nativeKeyInMemory: ref(true), nativeVaultLocked: ref(false) }
  const key = state.userKey.value
  const client = { available: true, generation: 0, invalidate() { this.generation++ } }
  const code = source.slice(source.indexOf('function lockZentralVault()'), source.indexOf('\nfunction updateItemAttachments('))
  const handlers = Function('zentralClient', 'window', 'document', 'nativeKeyInMemory', 'nativeVaultLocked', 'userKey',
    'clearSessionKey', 'resetVaultState', 'eraseZentralKey', `${code}; return {lockZentralVault,resumeZentralVault};`)(
    client, { MissionLebenWarden: { postMessage() {} } }, { visibilityState: 'visible' },
    state.nativeKeyInMemory, state.nativeVaultLocked, state.userKey, () => {}, () => { state.userKey.value = null; state.nativeKeyInMemory.value = false }, eraseZentralKey)
  handlers.lockZentralVault()
  assert.equal(state.nativeVaultLocked.value, true)
  assert.equal(state.userKey.value, null)
  assert.equal(new Uint8Array(key.encKey).some(Boolean), false)
  handlers.resumeZentralVault()
  assert.equal(state.nativeVaultLocked.value, false)
  assert.equal(state.userKey.value, null)
  assert.equal(client.generation, 1)
})
