import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { ref, watch } from 'vue'
import { mapSettledWithConcurrency } from '../src/utils/concurrency.js'
const script = readFileSync(new URL('../src/App.vue', import.meta.url), 'utf8')
const loadSource = script.slice(script.indexOf('async function loadVault('), script.indexOf('\nfunction resetVaultState()'))

function fixture() {
  const userKey = ref({}); const items = ref([]); const visibleItems = ref([]); const activeFilterLabel = ref('TOTP')
  // Model the already-restored child filter. Its synchronous update happens
  // during loadVault's item publication, before loadVault returns.
  watch(items, value => { visibleItems.value = value.filter(item => Boolean(item.login?.totp)); activeFilterLabel.value = 'TOTP' }, { flush: 'sync' })
  const sync = { Profile: { Id: 'synthetic-account' }, Ciphers: [
    { id: 'plain', name: 'Synthetic login', login: {} },
    { id: 'otp', name: 'Synthetic TOTP', login: { totp: 'synthetic-only' } },
  ] }
  const dependencies = { personalOnly: false, userKey, items, visibleItems, activeFilterLabel, vaultRevision: ref(1), isLoggedIn: ref(true), loading: ref(false),
    vaultProfile: ref({}), organizations: ref([]), organizationKeys: ref({}), folders: ref([]), collections: ref([]),
    restoreSelectedItemPending: ref(false), restoreSelectedItemFromStorage() {},
    VaultwardenApi: { sync: async () => sync }, toPascal: value => value, CIPHER_DECRYPT_CONCURRENCY: 16,
    mapSettledWithConcurrency, decryptCipher: async value => value, decorateCollection: value => value,
    t: (_, value) => value, console: { info() {}, warn() {}, error: (...args) => { throw new Error(args.join(' ')) } } }
  const load = Function(...Object.keys(dependencies), `${loadSource};return loadVault;`)(...Object.values(dependencies))
  return { load, visibleItems, activeFilterLabel, sync }
}

test('initial sync retains the restored TOTP filter instead of publishing all entries after the child filter runs', async () => {
  const f = fixture(); assert.equal(await f.load(), true)
  assert.deepEqual(f.visibleItems.value.map(item => item.id), ['otp'])
  assert.equal(f.activeFilterLabel.value, 'TOTP')
})

test('refresh also retains the active category while fresh unfiltered items are published', async () => {
  const f = fixture(); await f.load()
  f.sync.Ciphers.push({ id: 'new-plain', name: 'Another synthetic login', login: {} })
  assert.equal(await f.load(), true)
  assert.deepEqual(f.visibleItems.value.map(item => item.id), ['otp'])
  assert.equal(f.activeFilterLabel.value, 'TOTP')
})
