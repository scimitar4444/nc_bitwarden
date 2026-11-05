import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import * as Vue from 'vue'
import { parse as parseTemplate, compile } from '@vue/compiler-dom'
import { parse } from '@vue/compiler-sfc'
import { renderToString } from '@vue/server-renderer'

const app = parse(readFileSync(new URL('../src/App.vue', import.meta.url), 'utf8')).descriptor
const settings = parse(readFileSync(new URL('../src/components/WardenSettingsDialog.vue', import.meta.url), 'utf8')).descriptor
const link = parse(readFileSync(new URL('../src/components/ZentralDeviceLink.vue', import.meta.url), 'utf8')).descriptor

function elements(source) {
  const found = []
  function visit(node, parents = []) {
    if (node.type === 1) found.push({ node, parents })
    for (const child of node.children ?? []) visit(child, [...parents, node])
  }
  visit(parseTemplate(source))
  return found
}
const appElements = elements(app.template.content)
const header = appElements.find(({ node }) => node.props.some(p => p.name === 'class' && p.value?.content === 'bw-interface-mode')).node
const settingsDialog = appElements.find(({ node }) => node.tag === 'WardenSettingsDialog').node
const setupPrompt = appElements.find(({ node }) => node.tag === 'ZentralDeviceLink'
  && node.props.some(p => p.name === 'setup-prompt')).node
const importDialog = appElements.find(({ node }) => node.tag === 'ChromeImportDialog').node
const importSettings = elements(settings.template.content).find(({ node }) =>
  node.props.some(p => p.name === 'class' && p.value?.content.includes('bw-warden-settings__import'))).node

async function renderFragment(source, overrides = {}) {
  const render = Function('Vue', compile(source, { mode: 'function', prefixIdentifiers: true }).code)(Vue)
  const button = { setup: (_, { slots }) => () => Vue.h('button', slots.default?.()) }
  const phone = { setup: () => () => Vue.h('span', { 'data-phone-settings': '' }, 'Phone settings') }
  const dialog = { setup: (_, { slots }) => () => Vue.h('section', slots.deviceLink?.()) }
  return renderToString(Vue.h({
    components: { NcButton: button, NcLoadingIcon: { render: () => null }, RefreshIcon: { render: () => null },
      ZentralDeviceLink: phone, WardenSettingsDialog: dialog,
      ChromeImportDialog: { render: () => Vue.h('span', { 'data-import-dialog': '' }, 'Import dialog') } },
    setup: () => ({
      t: (_, value) => value, personalOnly: false, zentralClient: null, loading: false, sessionExpired: false,
      manualRefreshBlocked: false, manualRefreshPending: false, manualRefreshTitle: 'Refresh',
      interfaceModeSaving: false, isAdvancedMode: false, showChromeImport: false,
      showWardenSettings: true, isLoggedIn: true, userPreferences: {}, userKey: {}, vaultProfile: {},
      organizations: [], collections: [], sessionAccountEmail: '', masterPasswordForPhone: true,
      importDisabled: false, saving: false, changingPassword: false,
      setInterfaceMode() {}, refreshVault() {}, clearSessionKey() {}, loadVault() {},
      onPreferencesSaved() {}, onMasterPasswordChanged() {}, openChromeImport() {}, ...overrides,
    }), render,
  }))
}

test('phone management has its own settings section and a separate setup-only prompt', () => {
  const controls = appElements.filter(({ node }) => node.tag === 'ZentralDeviceLink')
  assert.equal(controls.length, 2)
  assert.equal(controls.filter(({ parents }) => parents.some(p => p.tag === 'WardenSettingsDialog')).length, 1)
  const slot = elements(settings.template.content).find(({ node }) => node.tag === 'slot'
    && node.props.some(p => p.name === 'name' && p.value?.content === 'deviceLink'))
  assert.ok(slot.parents.some(p => p.tag === 'section' && p.props.some(a => a.value?.content.includes('bw-warden-settings__phone'))))
  assert.equal(elements(link.template.content).some(({ node }) => node.tag === 'NcNoteCard'), false)
})

test('setup prompt only mounts after manual master-password unlock and completed vault loading', async () => {
  const ready = { zentralClient: { available: true }, masterPasswordForPhone: true,
    vaultProfile: { Id: 'synthetic-user' }, loading: false, sessionExpired: false, showWardenSettings: false }
  assert.match(await renderFragment(setupPrompt.loc.source, ready), /data-phone-settings/)
  for (const blocked of [{ zentralClient: null }, { zentralClient: { available: false } },
    { masterPasswordForPhone: false }, { vaultProfile: {} }, { loading: true },
    { sessionExpired: true }, { showWardenSettings: true }]) {
    assert.doesNotMatch(await renderFragment(setupPrompt.loc.source, { ...ready, ...blocked }), /data-phone-settings/)
  }
})

for (const client of [null, { available: false }]) {
  test(`ordinary browser uses settings for Import and receives no phone settings (${client === null ? 'default build' : 'no native bridge'})`, async () => {
    assert.doesNotMatch(await renderFragment(header.loc.source, { zentralClient: client }), />Import<\/button>/)
    assert.match(await renderFragment(importSettings.loc.source, { zentralClient: client }), /Open import/)
    assert.doesNotMatch(await renderFragment(settingsDialog.loc.source, { zentralClient: client }), /data-phone-settings/)
    assert.match(await renderFragment(importDialog.loc.source, { zentralClient: client, showChromeImport: true }), /data-import-dialog/)
  })
}

test('personal native app also imports from settings and exposes phone management only while usable', async () => {
  const native = { zentralClient: { available: true } }
  assert.doesNotMatch(await renderFragment(header.loc.source, native), />Import<\/button>/)
  assert.match(await renderFragment(importSettings.loc.source, native), /Open import/)
  assert.match(await renderFragment(importDialog.loc.source, { ...native, showChromeImport: true }), /data-import-dialog/)
  assert.match(await renderFragment(settingsDialog.loc.source, native), /data-phone-settings/)
  assert.doesNotMatch(await renderFragment(settingsDialog.loc.source, { ...native, sessionExpired: true }), /data-phone-settings/)
})

test('settings import stays disabled while blocked or changing vault settings', async () => {
  for (const key of ['importDisabled', 'saving', 'changingPassword']) {
    assert.match(await renderFragment(importSettings.loc.source, { [key]: true }), /<button[^>]*disabled/)
  }
})

test('opening import closes settings without stacking dialogs and respects active vault/session guards', () => {
  const source = app.scriptSetup.content
  const body = source.slice(source.indexOf('function openChromeImport()'), source.indexOf('\nfunction onMasterPasswordChanged()'))
  for (const blocked of [null, 'isLoggedIn', 'loading', 'sessionExpired', 'manualRefreshBlocked']) {
    const state = Object.fromEntries(Object.entries({ isLoggedIn: true, loading: false, sessionExpired: false,
      manualRefreshBlocked: false, showWardenSettings: true, showChromeImport: false }).map(([k, value]) => [k, Vue.ref(value)]))
    if (blocked) state[blocked].value = blocked !== 'isLoggedIn'
    Function(...Object.keys(state), `${body};openChromeImport();`)(...Object.values(state))
    assert.equal(state.showChromeImport.value, blocked === null)
    assert.equal(state.showWardenSettings.value, blocked !== null)
  }
})

function fixture(request, { masterPasswordVerified = true, clientAvailable = true, setupPrompt = false } = {}) {
  const mounted = []; const beforeUnmount = []; const emitted = []; const calls = []
  const client = { available: clientAvailable, request: async (...args) => { calls.push(args[0]); return request(...args) } }
  const source = link.scriptSetup.content.replace(/^import[^\n]*\n/gm, '')
  const build = Function('ref', 'computed', 'onMounted', 'onBeforeUnmount', 'defineProps', 'defineEmits', 't', 'getZentralUnlockClient',
    `${source}; return {supported,bound,requiresRelink,busy,notice,message,visible,run};`)
  const state = build(Vue.ref, Vue.computed, cb => mounted.push(cb), cb => beforeUnmount.push(cb),
    () => ({ masterPasswordVerified, setupPrompt, userKey: {} }), () => event => emitted.push(event),
    (_, value) => value, () => client)
  return { state, calls, emitted, mount: () => mounted[0](), unmount: () => beforeUnmount[0]() }
}
const status = { bound: false, requiresRelink: false }

test('successful enrollment remains successful when its follow-up status read times out', async () => {
  const f = fixture(async operation => {
    if (operation === 'enroll') return { bound: true }
    throw Object.assign(new Error('synthetic timeout'), { code: 'CONTEXT_EXPIRED' })
  })
  await f.state.run('enroll')
  assert.equal(f.state.bound.value, true)
  assert.deepEqual(f.emitted, ['linked'])
  assert.deepEqual(f.calls, ['enroll', 'status'])
  assert.match(f.state.notice.value, /change was saved/)
  assert.doesNotMatch(f.state.notice.value, /could not be changed/)
  assert.equal(f.state.busy.value, false)
})

test('successful disconnect is retained even if its follow-up read fails', async () => {
  const f = fixture(async operation => {
    if (operation === 'forget') return { bound: false }
    throw Object.assign(new Error('synthetic timeout'), { code: 'CONTEXT_EXPIRED' })
  })
  f.state.bound.value = true
  await f.state.run('forget')
  assert.equal(f.state.bound.value, false)
  assert.deepEqual(f.emitted, [])
  assert.match(f.state.notice.value, /change was saved/)
})

test('rejected enrollment does not claim a binding, clear the browser key or trigger another operation', async () => {
  const f = fixture(async () => { throw Object.assign(new Error('synthetic failure'), { code: 'SESSION_LOCKED' }) })
  await f.state.run('enroll')
  assert.equal(f.state.bound.value, false)
  assert.deepEqual(f.emitted, [])
  assert.deepEqual(f.calls, ['enroll'])
  assert.match(f.state.notice.value, /could not be changed/)
})

test('settings cannot enroll without current master-password proof', async () => {
  const f = fixture(async () => { throw new Error('Must not send') }, { masterPasswordVerified: false })
  await f.state.run('enroll')
  assert.deepEqual(f.calls, [])
  assert.deepEqual(f.emitted, [])
})

test('repeated clicks cannot duplicate enrollment and closing settings ignores its late result', async () => {
  let complete
  const f = fixture(() => new Promise(resolve => { complete = resolve }))
  const pending = f.state.run('enroll')
  await f.state.run('enroll')
  assert.deepEqual(f.calls, ['enroll'])
  f.unmount()
  complete({ bound: true })
  await pending
  assert.deepEqual(f.emitted, [])
  assert.equal(f.state.bound.value, false)
  assert.deepEqual(f.calls, ['enroll'])
})

test('opening settings reads a fresh binding status without changing it', async () => {
  const f = fixture(async operation => operation === 'capabilities' ? { supported: true } : { ...status, bound: true })
  await f.mount()
  assert.equal(f.state.supported.value, true)
  assert.equal(f.state.bound.value, true)
  assert.deepEqual(f.calls, ['capabilities', 'status'])
  assert.deepEqual(f.emitted, [])
})

test('unbound phone setup becomes visible after a supported fresh status read, without automatic enrollment', async () => {
  const f = fixture(async () => ({ ...status }), { setupPrompt: true })
  assert.equal(f.state.visible.value, false)
  await f.mount()
  assert.equal(f.state.visible.value, true)
  assert.deepEqual(f.calls, ['capabilities', 'status'])
  assert.deepEqual(f.emitted, [])
})

test('setup stays hidden for bound phones, changed bindings, unsupported apps and missing password proof', async () => {
  for (const [result, options] of [
    [{ bound: true, requiresRelink: false }, {}],
    [{ bound: false, requiresRelink: true }, {}],
    [status, { clientAvailable: false }],
    [status, { masterPasswordVerified: false }],
  ]) {
    const f = fixture(async () => result, { setupPrompt: true, ...options })
    await f.mount()
    assert.equal(f.state.visible.value, false)
    assert.equal(f.calls.includes('enroll'), false)
  }
})

test('explicit successful setup immediately hides its prompt even when the follow-up status fails', async () => {
  let enrolled = false
  const f = fixture(async operation => {
    if (operation === 'enroll') { enrolled = true; return { bound: true } }
    if (enrolled) throw Object.assign(new Error('synthetic timeout'), { code: 'CONTEXT_EXPIRED' })
    return { ...status }
  }, { setupPrompt: true })
  await f.mount()
  assert.equal(f.state.visible.value, true)
  await f.state.run('enroll')
  assert.equal(f.state.visible.value, false)
  assert.deepEqual(f.emitted, ['linked'])
  assert.deepEqual(f.calls, ['capabilities', 'status', 'enroll', 'status'])
})

test('cancelling native setup leaves the prompt available and makes no key or account change', async () => {
  const f = fixture(async operation => {
    if (operation === 'enroll') throw Object.assign(new Error('synthetic cancel'), { code: 'CANCELLED' })
    return { ...status }
  }, { setupPrompt: true })
  await f.mount()
  await f.state.run('enroll')
  assert.equal(f.state.visible.value, true)
  assert.equal(f.state.bound.value, false)
  assert.equal(f.state.notice.value, '')
  assert.deepEqual(f.emitted, [])
  assert.deepEqual(f.calls, ['capabilities', 'status', 'enroll'])
})
