import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import * as Vue from 'vue'
import { compile } from '@vue/compiler-dom'
import { parse } from '@vue/compiler-sfc'
import { renderToString } from '@vue/server-renderer'

const form = parse(readFileSync(new URL('../src/components/LoginForm.vue', import.meta.url), 'utf8')).descriptor
function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}
function ssoFixture({ native = true, setup = false, reauthenticate = false, autoUnlock = async () => null } = {}) {
  const calls = []; const events = []
  const state = Object.fromEntries(Object.entries({ loading: false, nativeUnlockPending: false,
    pendingSsoResult: null, email: '', masterPasswordSetupRequired: false, masterPasswordPolicy: {},
    masterPassword: '', confirmMasterPassword: '', info: '', error: '', passkeyUnlockConfig: null,
  }).map(([key, value]) => [key, Vue.ref(value)]))
  const result = { email: 'synthetic@example.org', requiresMasterPasswordSetup: setup, masterPasswordPolicy: { min_length: 16 } }
  const dependencies = { ...state, props: { reauthenticate },
    VaultwardenApi: { async getSsoResult() { calls.push('sso-result'); return result }, sync() { calls.push('sync') } },
    normalizePasswordPolicy: value => value, async assertReauthenticationAccount() { calls.push('check-account') },
    async clearUnexpectedSession() { calls.push('clear-unexpected') },
    getZentralUnlockClient: () => native ? { available: true } : null,
    async tryZentralUnlock() { calls.push('native-unlock'); return autoUnlock() },
    async loadPasskeyUnlockConfig() { calls.push('passkey-config') },
    async unlockSsoResult() { calls.push('manual-unlock') },
    emit: (...args) => events.push(args), t: (_, text) => text,
  }
  const code = form.scriptSetup.content.slice(form.scriptSetup.content.indexOf('async function loadSsoResult()'),
    form.scriptSetup.content.indexOf('\nasync function createInitialMasterPassword()'))
  const load = Function(...Object.keys(dependencies), `return (${code});`)(...Object.values(dependencies))
  return { state, calls, events, load, result }
}

test('native success needs no passkey-config request and preserves its validated initial sync', async () => {
  const opened = { masterKey: { synthetic: true }, initialSync: { Profile: { synthetic: true } } }
  const f = ssoFixture({ autoUnlock: async () => opened })
  await f.load()
  assert.deepEqual(f.calls, ['sso-result', 'native-unlock'])
  assert.deepEqual(f.events, [['logged-in', { ...opened, keepUnlocked: false, unlockMethod: 'zentral' }]])
  assert.equal(f.state.pendingSsoResult.value, null)
  assert.equal(f.state.nativeUnlockPending.value, false)
})

test('automatic native work is marked only while pending; missing binding restores manual/passkey fallback', async () => {
  const waiting = deferred()
  const f = ssoFixture({ autoUnlock: () => waiting.promise })
  const pending = f.load()
  await Promise.resolve(); await Promise.resolve()
  assert.equal(f.state.nativeUnlockPending.value, true)
  assert.equal(f.calls.includes('passkey-config'), false)
  waiting.resolve(null)
  await pending
  assert.equal(f.state.nativeUnlockPending.value, false)
  assert.deepEqual(f.state.pendingSsoResult.value, f.result)
  assert.match(f.state.info.value, /Enter your master password/)
  assert.deepEqual(f.calls, ['sso-result', 'native-unlock', 'passkey-config'])
})

test('native errors keep manual fallback and do not release a key; stale requests never emit a login', async () => {
  for (const code of ['SESSION_LOCKED', 'ACCOUNT_MISMATCH', 'CONTEXT_UNAVAILABLE', 'STALE_REQUEST']) {
    const f = ssoFixture({ autoUnlock: async () => { throw Object.assign(new Error('synthetic'), { code }) } })
    await f.load()
    assert.equal(f.state.nativeUnlockPending.value, false)
    assert.equal(f.state.loading.value, false)
    assert.equal(f.events.length, 0)
    assert.equal(f.calls.includes('passkey-config'), code !== 'STALE_REQUEST')
  }
})

test('ordinary browser still loads passkey config without invoking native unlock', async () => {
  const f = ssoFixture({ native: false })
  await f.load()
  assert.deepEqual(f.calls, ['sso-result', 'passkey-config'])
  assert.deepEqual(f.state.pendingSsoResult.value, f.result)
})

test('new-account setup and account-checked reauthentication never use the native shortcut', async () => {
  const setup = ssoFixture({ setup: true })
  await setup.load()
  assert.deepEqual(setup.calls, ['sso-result'])
  assert.equal(setup.state.masterPasswordSetupRequired.value, true)
  assert.equal(setup.state.masterPasswordPolicy.value.min_length, 16)
  assert.match(setup.state.info.value, /Create a master password/)
  const reauth = ssoFixture({ reauthenticate: true })
  await reauth.load()
  assert.deepEqual(reauth.calls, ['sso-result', 'check-account'])
  assert.equal(reauth.events[0][0], 'session-restored')
})

const renderForm = Function('Vue', compile(form.template.content, { mode: 'function', prefixIdentifiers: true }).code)(Vue)
async function render(overrides) {
  const stub = { setup: (_, { slots }) => () => Vue.h('div', slots.default?.()) }
  const input = { props: ['label'], setup: props => () => Vue.h('input', { 'data-field': props.label }) }
  return renderToString(Vue.h({ components: { NcLoadingIcon: { render: () => Vue.h('span', 'Loading') },
    NcButton: stub, NcNoteCard: stub, NcDialog: stub, NcPasswordField: input, NcTextField: input,
    LockOutlineIcon: { render: () => null } },
  setup: () => ({ embedded: false, initializing: false, nativeUnlockPending: false,
    unlockTitle: 'Unlock vault', providerLabel: 'Vaultwarden', reauthenticate: false, error: '', info: '',
    nativeReauthentication: false, classicMode: false, masterPasswordSetupRequired: false,
    showSsoStartHint: false, showPasskeyUnlock: false, showMasterPasswordSection: true,
    loading: false, passkeyUnlockLoading: false, masterPasswordLabel: 'Master password', masterPassword: '',
    confirmMasterPassword: '', ssoTwoFactorRequired: false, classicTwoFactorToken: '', ssoTwoFactorToken: '',
    keepUnlocked: false, tabUnlockMode: 'user_choice', primaryDisabled: true, primaryLabel: 'Unlock vault',
    ssoEnabled: true, classicLoginAllowed: false, showNativeReauthConfirmation: false,
    effectivePasswordPolicy: { min_length: 12 }, passwordPolicyChecks: {}, masterPasswordLossAcknowledged: false,
    unlockSsoResultWithPasskey() {}, submitPrimary() {}, toggleLoginMode() {}, resolveNativeReauthentication() {},
    t: (_, text) => text, ...overrides }), render: renderForm,
  }))
}

test('initial settings and actual automatic unlock show progress rather than misleading classic/TOTP/password fields', async () => {
  for (const phase of ['initializing', 'nativeUnlockPending']) {
    const html = await render({ [phase]: true, classicMode: true, ssoTwoFactorRequired: true })
    assert.match(html, /Restoring vault session/)
    assert.doesNotMatch(html, /<input/)
  }
})

test('manual password, required Vaultwarden TOTP and first-user policy remain visible after automatic work', async () => {
  assert.match(await render({}), /data-field="Master password"/)
  assert.match(await render({ ssoTwoFactorRequired: true, showMasterPasswordSection: false }), /data-field="Vaultwarden authenticator code"/)
  const setup = await render({ masterPasswordSetupRequired: true, masterPasswordLabel: 'Create master password' })
  assert.match(setup, /data-field="Create master password"/)
  assert.match(setup, /data-field="Repeat master password"/)
  assert.match(setup, /Important: No password reset is possible/)
})

test('native App boot clears a tab key and mounts login without waiting for settings or restoring a native/browser key', async () => {
  const source = readFileSync(new URL('../src/App.vue', import.meta.url), 'utf8')
  const code = source.slice(source.indexOf('onMounted(async () => {'), source.indexOf('\nonBeforeUnmount('))
  for (const native of [true, false]) {
    const settings = deferred(); let mount; let settingsDone = false; let restored = 0; let cleared = 0
    const restoringSession = Vue.ref(true)
    const dependencies = {
      onMounted: callback => { mount = callback },
      window: { addEventListener() {}, MissionLebenWarden: native ? { postMessage() {} } : null },
      document: { addEventListener() {} }, zentralClient: native ? {} : null,
      ZENTRAL_LOCK_EVENT: 'synthetic-lock', WARDEN_SESSION_EXPIRED_EVENT: 'synthetic-expiry',
      lockZentralVault() {}, resumeZentralVault() {}, handleNativeVisibility() {}, handleWardenSessionExpired() {},
      loadOrganizationNoticeSettings: () => settings.promise.then(value => { settingsDone = true; return value }),
      clearSessionKey() { cleared++ }, restoreSessionKey() { restored++; return null }, restoringSession,
      userKey: Vue.ref(null), restoreSelectedItemPending: Vue.ref(false), vaultRevision: Vue.ref(0), isLoggedIn: Vue.ref(false),
      sessionExpired: Vue.ref(false), async loadVault() { throw Error('No vault without fresh login') }, resetVaultState() {},
    }
    Function(...Object.keys(dependencies), code)(...Object.values(dependencies))
    const pending = mount()
    await Promise.resolve()
    assert.equal(settingsDone, false)
    assert.equal(restored, 0)
    assert.equal(restoringSession.value, !native)
    assert.equal(cleared, native ? 1 : 0)
    assert.equal(dependencies.isLoggedIn.value, false)
    settings.resolve(true)
    await pending
    assert.equal(restored, native ? 0 : 1)
    assert.equal(restoringSession.value, false)
  }
})
