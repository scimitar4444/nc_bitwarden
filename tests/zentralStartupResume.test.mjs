import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { ref } from 'vue'
import { parse } from '@vue/compiler-sfc'
import { shouldAutoStartSso } from '../src/utils/ssoLogin.js'

const source = parse(readFileSync(new URL('../src/components/LoginForm.vue', import.meta.url), 'utf8')).descriptor.scriptSetup.content
const mountCode = source.slice(source.indexOf('onMounted(async () => {'), source.indexOf('\nasync function resumeNativeSession()'))
const resumeCode = source.slice(source.indexOf('async function resumeNativeSession()'), source.indexOf('\nonBeforeUnmount('))

function fixture({ settings = { sso_enabled: true, classic_login_allowed: false }, ssoReturn = '', reauthenticate = false,
  resumeAvailable = true, unlock = async () => null } = {}) {
  let mount
  const calls = []; const events = []
  const state = Object.fromEntries(Object.entries({ initializing: true, nativeUnlockPending: false,
    serverType: '', customUrl: '', ssoEnabled: false, passkeyUnlockEnabled: false, classicLoginAllowed: true,
    classicMode: true, email: '',
  }).map(([key, value]) => [key, ref(value)]))
  const dependencies = { ...state, props: { reauthenticate }, shouldAutoStartSso,
    window: { addEventListener() {} }, handleSsoMessage() {}, onMounted: callback => { mount = callback },
    consumeSsoReturn: () => ({ handledByOpener: false, status: ssoReturn }),
    VaultwardenApi: { async getSettings() { return settings }, async getCurrentUserProfile() { return { email: 'synthetic@example.org' } }, sync() {} },
    applyTabUnlockSettings() {}, async processSsoStatus(status) { calls.push(`sso-return:${status}`) },
    async startSsoLogin() { calls.push('full-sso') },
    getZentralUnlockClient: () => ({ resumeAvailable }),
    async tryZentralResume() { calls.push('resume'); return unlock() },
    emit: (...args) => events.push(args),
  }
  const resume = Function(...Object.keys(dependencies), `return (${resumeCode});`)(...Object.values(dependencies))
  Function(...Object.keys(dependencies), 'resumeNativeSession', mountCode)(...Object.values(dependencies), resume)
  return { calls, events, state, mount }
}

test('initial eligible startup publishes only a validated resume result and never starts SSO afterwards', async () => {
  const opened = { masterKey: { synthetic: true }, initialSync: { Profile: { synthetic: true } } }
  const f = fixture({ unlock: async () => opened })
  await f.mount()
  assert.deepEqual(f.calls, ['resume'])
  assert.deepEqual(f.events, [['logged-in', { ...opened, keepUnlocked: false, unlockMethod: 'zentral' }]])
  assert.equal(f.state.initializing.value, false)
  assert.equal(f.state.nativeUnlockPending.value, false)
})

test('old app or disabled resume feature follows the original complete SSO path without a resume request', async () => {
  const f = fixture({ resumeAvailable: false })
  await f.mount()
  assert.deepEqual(f.calls, ['full-sso'])
  assert.equal(f.events.length, 0)
})

test('every SSO return, manual-login configuration and reauthentication retain their existing challenge/draft path', async () => {
  for (const status of ['complete', 'twofactor', 'error', 'unknown']) {
    const f = fixture({ ssoReturn: status })
    await f.mount()
    assert.deepEqual(f.calls, [`sso-return:${status}`])
    assert.equal(f.events.length, 0)
  }
  for (const options of [{ reauthenticate: true }, { settings: { sso_enabled: true, classic_login_allowed: true } },
    { settings: { sso_enabled: false, classic_login_allowed: false } }, { settings: {} }]) {
    const f = fixture(options)
    await f.mount()
    assert.deepEqual(f.calls, [])
    assert.equal(f.events.length, 0)
  }
})

test('failed proof, unsupported old native, missing binding and unavailable provider fall back to full SSO without a key', async () => {
  for (const code of ['APP_ACCESS_DENIED', 'APP_ACCESS_UNAVAILABLE', 'UNSUPPORTED', 'SESSION_LOCKED',
    'NOT_BOUND', 'KEY_REVISION_CHANGED', 'CONTEXT_UNAVAILABLE', 'CONTEXT_EXPIRED', 'INVALID_REQUEST', 'INTERNAL_ERROR']) {
    const f = fixture({ unlock: async () => { throw Object.assign(Error('synthetic'), { code }) } })
    await f.mount()
    assert.deepEqual(f.calls, ['resume', 'full-sso'])
    assert.equal(f.events.length, 0)
    assert.equal(f.state.nativeUnlockPending.value, false)
  }
  const missing = fixture()
  await missing.mount()
  assert.deepEqual(missing.calls, ['resume', 'full-sso'])
})

test('lock/navigation while resuming aborts the operation without triggering an SSO navigation', async () => {
  const f = fixture({ unlock: async () => { throw Object.assign(Error('synthetic'), { code: 'STALE_REQUEST' }) } })
  await f.mount()
  assert.deepEqual(f.calls, ['resume'])
  assert.equal(f.events.length, 0)
  assert.equal(f.state.initializing.value, false)
})

test('pending native resume keeps the startup progress visible and cannot start the fallback early', async () => {
  let resolve
  const waiting = new Promise(done => { resolve = done })
  const f = fixture({ unlock: () => waiting })
  const pending = f.mount()
  for (let i = 0; i < 4; i++) await Promise.resolve()
  assert.equal(f.state.initializing.value, true)
  assert.equal(f.state.nativeUnlockPending.value, true)
  assert.deepEqual(f.calls, ['resume'])
  resolve(null)
  await pending
  assert.deepEqual(f.calls, ['resume', 'full-sso'])
})
