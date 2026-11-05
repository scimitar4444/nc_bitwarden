import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import * as Vue from 'vue'
import { parse } from '@vue/compiler-sfc'
import { parseScannedTotp } from '../src/utils/scannedTotp.js'
import { ZentralTotpScanner } from '../src/services/zentralTotpScanner.js'
import { ZENTRAL_ENTRY_URL, ZENTRAL_LOCK_EVENT } from '../src/services/zentralUnlock.js'

const uri = 'otpauth://totp/Example%3Asynthetic%40example.test?secret=JBSWY3DPEHPK3PXP&issuer=Example'

test('single-account TOTP QR is canonicalized with explicit generation parameters', () => {
  const parsed = parseScannedTotp(uri)
  assert.equal(parsed.issuer, 'Example')
  assert.equal(parsed.account, 'synthetic@example.test')
  assert.equal(parsed.digits, 6)
  assert.equal(parsed.period, 30)
  assert.equal(parsed.algorithm, 'SHA1')
  assert.equal(parseScannedTotp(parsed.uri).uri, parsed.uri)
  for (const algorithm of ['SHA1', 'SHA256', 'SHA512']) {
    assert.equal(parseScannedTotp(uri + '&algorithm=' + algorithm + '&digits=8&period=60').algorithm, algorithm)
  }
})

test('HOTP, migration, foreign and malformed QR codes reject without echoing the secret', () => {
  for (const [source, code] of [
    [uri.replace('/totp/', '/hotp/'), 'HOTP_UNSUPPORTED'],
    ['otpauth-migration://offline?data=synthetic-private-data', 'TOTP_MIGRATION_UNSUPPORTED'],
    ['https://example.test/?secret=synthetic-private-data', 'INVALID_TOTP_QR'],
    ['JBSWY3DPEHPK3PXP', 'INVALID_TOTP_QR'],
    [uri + '&secret=OTHER', 'INVALID_TOTP_QR'], [uri + '&issuer=Example', 'INVALID_TOTP_QR'],
    [uri.replace('issuer=Example', 'issuer=Other'), 'INVALID_TOTP_QR'],
    [uri + '&counter=1', 'INVALID_TOTP_QR'], [uri + '&algorithm=MD5', 'INVALID_TOTP_QR'],
    [uri + '&digits=7', 'INVALID_TOTP_QR'], [uri + '&digits=6oops', 'INVALID_TOTP_QR'],
    [uri + '&period=0', 'INVALID_TOTP_QR'], [uri + '&period=301', 'INVALID_TOTP_QR'],
    [uri + '&period=30oops', 'INVALID_TOTP_QR'], [uri + '#fragment', 'INVALID_TOTP_QR'],
    [uri.replace('totp/', 'user@totp/'), 'INVALID_TOTP_QR'],
    [uri.replace('JBSWY3DPEHPK3PXP', 'ABC'), 'INVALID_TOTP_QR'],
    [uri.replace('JBSWY3DPEHPK3PXP', 'AB'), 'INVALID_TOTP_QR'],
    [uri.replace('JBSWY3DPEHPK3PXP', 'MY====='), 'INVALID_TOTP_QR'],
    [uri.replace('Example%3A', '%0AExample%3A'), 'INVALID_TOTP_QR'],
    [uri.replace('Example%3A', '%XXExample%3A'), 'INVALID_TOTP_QR'],
    [uri + '\n', 'INVALID_TOTP_QR'], ['x'.repeat(8193), 'INVALID_TOTP_QR'],
  ]) assert.throws(() => parseScannedTotp(source), { code, message: code })
  assert.equal(parseScannedTotp(uri.replace('JBSWY3DPEHPK3PXP', 'MY======')).digits, 6)
})

function bridgeFixture(options = {}) {
  const view = new EventTarget()
  view.top = view; view.location = { href: ZENTRAL_ENTRY_URL }
  view.document = new EventTarget(); view.document.visibilityState = 'visible'
  const requests = []
  view.MissionLebenWardenTotp = { postMessage: raw => requests.push(JSON.parse(raw)) }
  const scanner = new ZentralTotpScanner({ view, enabled: true, timeoutMs: 100, ...options })
  function reply(result, extra = {}) {
    view.MissionLebenWardenTotp.onmessage?.({ data: JSON.stringify({ version: 1,
      requestId: requests[0].requestId, ok: true, result, ...extra }) })
  }
  return { view, scanner, requests, reply }
}

test('scanner is an optional isolated bridge and capabilities never prompt the camera', async () => {
  const f = bridgeFixture()
  const capability = f.scanner.request('capabilities')
  assert.deepEqual(Object.keys(f.requests[0]), ['version', 'requestId', 'operation'])
  assert.equal(f.requests[0].operation, 'capabilities')
  f.reply({ scanTotp: true }); assert.deepEqual(await capability, { scanTotp: true })
  assert.equal(f.requests.length, 1)
  f.scanner.dispose()
  const old = bridgeFixture(); delete old.view.MissionLebenWardenTotp
  await assert.rejects(old.scanner.request('scanTotp'), { code: 'UNSUPPORTED' })
  assert.equal(old.requests.length, 0); old.scanner.dispose()
})

test('scanner bridge works in the regular native view without any personal-vault marker', async () => {
  const f = bridgeFixture()
  f.view.navigator = { userAgent: 'MissionLebenPortal/0.27.0 MissionLebenBuild/112 MissionLebenMode/personal MissionLebenEnrollment/personal-employee MissionLebenWardenRelay/1 MissionLebenWardenNative/1 MissionLebenWardenResume/1' }
  assert.equal(f.scanner.available, true)
  const pending = f.scanner.request('capabilities')
  f.reply({ scanTotp: true })
  assert.deepEqual(await pending, { scanTotp: true })
  f.scanner.dispose()
})

test('scanner rejects foreign origins, frames, query/hash and hidden pages', async () => {
  for (const change of [f => { f.view.top = {} }, f => { f.view.location.href += '?other' },
    f => { f.view.location.href += '#other' }, f => { f.view.location.href = 'https://foreign.test/' },
    f => { f.view.document.visibilityState = 'hidden' }]) {
    const f = bridgeFixture(); change(f)
    await assert.rejects(f.scanner.request('scanTotp'), { code: 'UNSUPPORTED' })
    assert.equal(f.requests.length, 0); f.scanner.dispose()
  }
})

test('scanner binds one result to one request and strictly validates response envelopes', async () => {
  for (const [result, extra] of [[{ uri }, {}], [{ uri, seed: 'forbidden' }, {}],
    [{ uri }, { version: 2 }], [{ uri: 'https://foreign.test/' }, {}],
    [{ uri }, { padding: 'unexpected' }]]) {
    const f = bridgeFixture(); const pending = f.scanner.request('scanTotp')
    await assert.rejects(f.scanner.request('scanTotp'), { code: 'INVALID_REQUEST' })
    f.reply(result, { ...extra, requestId: crypto.randomUUID() })
    assert.ok(f.scanner.pending)
    f.reply(result, extra)
    if (Object.keys(result).length === 1 && result.uri === uri && !Object.keys(extra).length) {
      assert.deepEqual(await pending, { uri })
    } else await assert.rejects(pending)
    assert.equal(f.scanner.pending, null); f.scanner.dispose()
  }
})

for (const lifecycle of ['pagehide', 'hidden', ZENTRAL_LOCK_EVENT, 'dispose']) {
  test(`scanner discards late results and cancels native capture after ${lifecycle}`, async () => {
    const f = bridgeFixture(); const pending = f.scanner.request('scanTotp')
    const receiver = f.view.MissionLebenWardenTotp.onmessage
    if (lifecycle === 'dispose') f.scanner.dispose()
    else if (lifecycle === 'hidden') {
      f.view.document.visibilityState = 'hidden'; f.view.document.dispatchEvent(new Event('visibilitychange'))
    } else f.view.dispatchEvent(new Event(lifecycle))
    await assert.rejects(pending, { code: 'STALE_REQUEST' })
    assert.equal(f.requests[1].operation, 'cancel')
    assert.equal(f.requests[1].requestId, f.requests[0].requestId)
    assert.deepEqual(Object.keys(f.requests[1]), ['version', 'requestId', 'operation'])
    receiver({ data: JSON.stringify({ version: 1, requestId: f.requests[0].requestId, ok: true, result: { uri } }) })
    assert.equal(f.scanner.pending, null); f.scanner.dispose()
  })
}

test('scanner timeout cancels capture and unknown errors never surface native diagnostic text', async () => {
  const f = bridgeFixture({ timeoutMs: 1 })
  await assert.rejects(f.scanner.request('scanTotp'), { code: 'SCAN_TIMEOUT' })
  assert.equal(f.requests[1].operation, 'cancel'); f.scanner.dispose()
  const g = bridgeFixture(); const pending = g.scanner.request('scanTotp')
  g.reply(undefined, { ok: false, error: { code: 'private-native-error', details: 'secret' } })
  await assert.rejects(pending, { code: 'INTERNAL_ERROR', message: 'INTERNAL_ERROR' }); g.scanner.dispose()
})

for (const code of ['APP_ACCESS_DENIED', 'APP_ACCESS_UNAVAILABLE']) {
  test(`fresh application access failure stays distinct: ${code}`, async () => {
    const f = bridgeFixture(); const pending = f.scanner.request('scanTotp')
    f.reply(undefined, { ok: false, error: { code } })
    await assert.rejects(pending, { code, message: code })
    f.scanner.dispose()
  })
}

test('oversized UTF-8 native replies are rejected before parsing/adoption', async () => {
  const f = bridgeFixture(); const pending = f.scanner.request('scanTotp')
  f.view.MissionLebenWardenTotp.onmessage({ data: 'ä'.repeat(9000) })
  await assert.rejects(pending, { code: 'INVALID_REQUEST' })
  assert.equal(f.requests[1].operation, 'cancel'); f.scanner.dispose()
})

const descriptor = parse(readFileSync(new URL('../src/components/TotpQrCapture.vue', import.meta.url), 'utf8')).descriptor
function componentFixture(request = async operation => operation === 'capabilities' ? { scanTotp: true } : { uri }, { available = true } = {}) {
  const mounted = []; const unmounted = []; const stops = []; const events = []
  const view = new EventTarget(); const document = new EventTarget(); document.visibilityState = 'visible'
  let cancellations = 0
  const client = { available, request, cancel() { cancellations++ }, dispose() {} }
  const props = Vue.reactive({ enabled: true, eligible: true, disabled: false, contextKey: 'own-synthetic-item' })
  const draft = { totp: 'previous-manual-value', name: 'synthetic title', password: 'synthetic password' }
  const source = descriptor.scriptSetup.content.replace(/^import[^\n]*\n/gm, '')
  const state = Function('ref', 'watch', 'onMounted', 'onBeforeUnmount', 'defineProps', 'defineEmits', 't',
    'ZentralTotpScanner', 'parseScannedTotp', 'ZENTRAL_LOCK_EVENT', 'window', 'document',
    `${source};return {scan,reset,busy,supported,message};`)(
    Vue.ref, (source, cb, options) => stops.push(Vue.watch(source, cb, options)),
    cb => mounted.push(cb), cb => unmounted.push(cb), () => props,
    () => (...args) => { events.push(args); if (args[0] === 'accept') draft.totp = args[1] },
    (_, text) => text, function () { return client }, parseScannedTotp, ZENTRAL_LOCK_EVENT, view, document,
  )
  return { state, props, events, draft, view, document, mount: () => mounted[0](),
    unmount: () => { unmounted[0](); stops.forEach(stop => stop()) }, cancellations: () => cancellations }
}

test('ordinary browsers and old clients without a scanner keep manual entry with no camera or capability request', async () => {
  for (const scenario of ['browser', 'old-native']) {
    const requests = []
    const f = componentFixture(async operation => { requests.push(operation); return { scanTotp: true } },
      { available: scenario !== 'old-native' })
    if (scenario === 'browser') f.props.enabled = false
    await f.mount(); await f.state.scan()
    assert.deepEqual(requests, [])
    assert.equal(f.state.supported.value, false)
    assert.deepEqual(f.events, [])
    f.unmount()
  }
})

test('an explicit unsupported capability keeps the manual field usable and never starts scanning', async () => {
  const requests = []
  const f = componentFixture(async operation => { requests.push(operation); return { scanTotp: false } })
  await f.mount(); await f.state.scan()
  assert.deepEqual(requests, ['capabilities'])
  assert.equal(f.state.supported.value, false)
  assert.equal(f.state.message.value, '')
  assert.deepEqual(f.events, [])
  f.unmount()
})

test('one explicit scan inserts a valid QR exactly once directly into the draft; Save stays separate', async () => {
  let complete; let scans = 0
  const f = componentFixture(operation => {
    if (operation === 'capabilities') return Promise.resolve({ scanTotp: true })
    scans++; return new Promise(resolve => { complete = resolve })
  })
  await f.mount()
  assert.deepEqual(f.events, [])
  const before = { ...f.draft }; const pending = f.state.scan()
  assert.deepEqual(f.draft, before)
  await f.state.scan() // A second click while capture is pending cannot start another scan.
  assert.equal(scans, 1); assert.deepEqual(f.events, [])
  complete({ uri }); await pending
  assert.deepEqual(f.events, [['accept', parseScannedTotp(uri).uri]])
  assert.deepEqual(f.draft, { ...before, totp: parseScannedTotp(uri).uri })
  complete({ uri }); await Promise.resolve()
  assert.equal(f.events.length, 1)
  assert.equal(f.state.busy.value, false)
  assert.equal(f.state.message.value, 'QR code inserted. Save the item to keep it.')
  assert.doesNotMatch(descriptor.scriptSetup.content, /\bconfirm\s*\(|VaultwardenApi|clipboard|localStorage|sessionStorage|console\./u)
  assert.doesNotMatch(descriptor.template.content, /preview|secret|seed|@click="accept"|Use in this item|Discard/u)
  f.unmount()
})

for (const lifecycle of ['cancel', 'pagehide', 'hidden', ZENTRAL_LOCK_EVENT, 'unmount']) {
  test(`direct scan rejects a late result after ${lifecycle} and preserves every draft field`, async () => {
    let complete
    const f = componentFixture(operation => operation === 'capabilities' ? Promise.resolve({ scanTotp: true })
      : new Promise(resolve => { complete = resolve }))
    await f.mount(); const before = { ...f.draft }; const pending = f.state.scan()
    if (lifecycle === 'cancel') f.state.reset()
    else if (lifecycle === 'unmount') f.unmount()
    else if (lifecycle === 'hidden') {
      f.document.visibilityState = 'hidden'; f.document.dispatchEvent(new Event('visibilitychange'))
    } else f.view.dispatchEvent(new Event(lifecycle))
    complete({ uri }); await pending
    assert.deepEqual(f.events, []); assert.deepEqual(f.draft, before)
    assert.equal(f.state.message.value, ''); assert.ok(f.cancellations() >= 2)
    if (lifecycle !== 'unmount') f.unmount()
  })
}

for (const [scenario, change] of [
  ['readonly/owner change', f => { f.props.eligible = false }],
  ['saving/session expiry', f => { f.props.disabled = true }],
  ['native disabled', f => { f.props.enabled = false }],
  ['item change', f => { f.props.contextKey = 'another-item' }],
  ['destination change and back in the same tick', f => {
    const prior = f.props.contextKey; f.props.contextKey = 'another-personal-folder'; f.props.contextKey = prior
  }],
]) {
  test(`pending direct scan cannot adopt after ${scenario}`, async () => {
    let complete
    const f = componentFixture(operation => operation === 'capabilities' ? Promise.resolve({ scanTotp: true })
      : new Promise(resolve => { complete = resolve }))
    await f.mount(); const before = { ...f.draft }; const pending = f.state.scan()
    change(f); complete({ uri }); await pending
    assert.deepEqual(f.events, []); assert.deepEqual(f.draft, before)
    f.unmount()
  })
}

test('ineligible, expired/saving and unmounted forms cannot start a scan', async () => {
  for (const change of [f => { f.props.eligible = false }, f => { f.props.disabled = true }, f => f.unmount()]) {
    let scans = 0
    const f = componentFixture(async operation => {
      if (operation === 'capabilities') return { scanTotp: true }
      scans++; return { uri }
    })
    await f.mount(); change(f); await f.state.scan()
    assert.equal(scans, 0); assert.deepEqual(f.events, [])
    f.unmount()
  }
})

for (const code of ['CANCELLED', 'STALE_REQUEST', 'SCAN_TIMEOUT', 'PERMISSION_DENIED', 'SESSION_LOCKED', 'INVALID_TOTP_QR']) {
  test(`failed direct scan ${code} leaves the existing draft intact`, async () => {
    const f = componentFixture(async operation => {
      if (operation === 'capabilities') return { scanTotp: true }
      throw Object.assign(new Error(code), { code })
    })
    await f.mount(); const before = { ...f.draft }; await f.state.scan()
    assert.deepEqual(f.events, []); assert.deepEqual(f.draft, before)
    assert.equal(f.state.busy.value, false); f.unmount()
  })
}

test('independent component parsing rejects an invalid QR even if the native client returns it', async () => {
  const f = componentFixture(async operation => operation === 'capabilities' ? { scanTotp: true }
    : { uri: 'https://foreign.test/?secret=private-input' })
  await f.mount(); const before = { ...f.draft }; await f.state.scan()
  assert.deepEqual(f.events, []); assert.deepEqual(f.draft, before)
  assert.equal(f.state.message.value, 'This QR code is not a supported TOTP setup code.'); f.unmount()
})

test('cancel A then scan B: a late A result cannot adopt or clear the busy state for B', async () => {
  const complete = []
  const f = componentFixture(operation => operation === 'capabilities' ? Promise.resolve({ scanTotp: true })
    : new Promise(resolve => complete.push(resolve)))
  await f.mount(); const a = f.state.scan(); f.state.reset(); const b = f.state.scan()
  complete[0]({ uri }); await a
  assert.deepEqual(f.events, []); assert.equal(f.state.busy.value, true)
  complete[1]({ uri }); await b
  assert.deepEqual(f.events, [['accept', parseScannedTotp(uri).uri]])
  assert.equal(f.state.busy.value, false); f.unmount()
})

test('application access denial/unavailability keeps the draft untouched and offers no automatic retry', async () => {
  for (const code of ['APP_ACCESS_DENIED', 'APP_ACCESS_UNAVAILABLE']) {
    let scans = 0
    const f = componentFixture(async operation => {
      if (operation === 'capabilities') return { scanTotp: true }
      scans++; throw Object.assign(new Error(code), { code })
    })
    await f.mount(); await f.state.scan()
    assert.equal(scans, 1)
    assert.deepEqual(f.events, [])
    assert.match(f.state.message.value, code === 'APP_ACCESS_DENIED' ? /was denied/ : /could not be verified/)
    f.unmount()
  }
})
