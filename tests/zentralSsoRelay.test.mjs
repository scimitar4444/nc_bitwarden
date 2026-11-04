import assert from 'node:assert/strict'
import test from 'node:test'
import { startZentralSsoRelay } from '../src/services/zentralSsoRelay.js'

const target = 'https://id.mission-leben.de/application/o/authorize/'
const callback = 'https://pw.mission-leben.de/identity/connect/oidc-signin'
function fixture({ capabilities = { supported: true, ssoRelayVersion: 1 } } = {}) {
  const client = { available: true, generation: 0, async request(op) { assert.equal(op, 'capabilities'); return capabilities } }
  let starts = 0
  const query = new URLSearchParams({ redirect_uri: callback, response_type: 'code', state: 'synthetic' })
  const response = { url: target + '?' + query, ssoRelayVersion: 1 }
  const start = async () => { starts++; return response }
  return { client, start, response, starts: () => starts }
}

test('native SSO requires relay capability before the backend start', async () => {
  for (const capabilities of [{ supported: true }, { supported: true, ssoRelayVersion: 0 }, null]) {
    const f = fixture({ capabilities })
    await assert.rejects(startZentralSsoRelay(f.client, f.start), { code: 'RELAY_UPDATE_REQUIRED' })
    assert.equal(f.starts(), 0)
  }
})

test('new app obtains only a validated Authentik navigation', async () => {
  const f = fixture()
  assert.equal(await startZentralSsoRelay(f.client, f.start), f.response)
  assert.equal(f.starts(), 1)
})

test('cancelled native reauthentication never starts SSO or discards the current page', async () => {
  const f = fixture()
  let capabilityCalls = 0
  const fields = { password: 'synthetic-unsaved', confirmation: 'synthetic-confirm', message: 'keep this status' }
  const before = { ...fields }
  f.client.request = async () => { capabilityCalls++; return { supported: true, ssoRelayVersion: 1 } }
  await assert.rejects(startZentralSsoRelay(f.client, () => {
    fields.password = ''; fields.confirmation = ''; fields.message = ''
    return f.start()
  }, { reauthenticate: true, confirmNavigation: async () => false }), { code: 'CANCELLED' })
  assert.deepEqual(fields, before)
  assert.equal(f.starts(), 0)
  assert.equal(capabilityCalls, 0)
})

test('native reauthentication needs explicit consent before the flow starts', async () => {
  const f = fixture(); let confirmations = 0
  assert.equal(await startZentralSsoRelay(f.client, f.start, {
    reauthenticate: true, confirmNavigation: async () => { confirmations++; assert.equal(f.starts(), 0); return true },
  }), f.response)
  assert.equal(confirmations, 1)
  assert.equal(f.starts(), 1)
})

test('late confirmation after native lock does not navigate or start a session', async () => {
  const f = fixture()
  await assert.rejects(startZentralSsoRelay(f.client, f.start, {
    reauthenticate: true, confirmNavigation: async () => { f.client.generation++; return true },
  }), { code: 'STALE_REQUEST' })
  assert.equal(f.starts(), 0)
})

test('overlapping clicks with delayed capability cause only one confirmation and backend start', async () => {
  const f = fixture()
  let answer; let capabilities = 0; let confirmations = 0
  f.client.request = () => { capabilities++; return new Promise((resolve) => { answer = resolve }) }
  const options = { reauthenticate: true, confirmNavigation: async () => { confirmations++; return true } }
  const first = startZentralSsoRelay(f.client, f.start, options)
  await Promise.resolve()
  await assert.rejects(startZentralSsoRelay(f.client, f.start, options), { code: 'STALE_REQUEST' })
  assert.equal(capabilities, 1)
  assert.equal(confirmations, 1)
  answer({ supported: true, ssoRelayVersion: 1 })
  await first
  assert.equal(f.starts(), 1)
})

test('cancel and failed capability both release the in-flight guard for a fresh attempt', async () => {
  const f = fixture()
  await assert.rejects(startZentralSsoRelay(f.client, f.start, { reauthenticate: true, confirmNavigation: async () => false }), { code: 'CANCELLED' })
  f.client.request = async () => { throw new Error('synthetic-capability-failure') }
  await assert.rejects(startZentralSsoRelay(f.client, f.start), /synthetic-capability-failure/)
  f.client.request = async () => ({ supported: true, ssoRelayVersion: 1 })
  await startZentralSsoRelay(f.client, f.start)
  assert.equal(f.starts(), 1)
})

for (const url of [
  'https://pw.mission-leben.de/identity/connect/authorize',
  'https://id.mission-leben.de.evil.test/application/o/authorize/',
  'http://id.mission-leben.de/application/o/authorize/',
  target.replace('id.mission-leben.de', 'id.mission-leben.de:8443'),
  target.replace('https://', 'https://user@'),
  target + '?redirect_uri=' + encodeURIComponent(callback) + '&response_type=code#secret',
  target + '?redirect_uri=' + encodeURIComponent(callback) + '&response_type=code&response_mode=form_post',
  target + '?redirect_uri=' + encodeURIComponent(callback) + '&response_type=code&state=a&state=b',
  target + '?redirect_uri=https%3A%2F%2Fevil.test&response_type=code',
]) test('reject unexpected relay response: ' + url, async () => {
  const f = fixture(); f.response.url = url
  await assert.rejects(startZentralSsoRelay(f.client, f.start), { code: 'CONTEXT_UNAVAILABLE' })
})

test('old backend cannot silently downgrade native SSO to private browser navigation', async () => {
  const f = fixture(); delete f.response.ssoRelayVersion
  await assert.rejects(startZentralSsoRelay(f.client, f.start), { code: 'CONTEXT_UNAVAILABLE' })
})

test('navigation/background lock invalidates pending capability and backend responses', async () => {
  const before = fixture(); before.client.available = false
  await assert.rejects(startZentralSsoRelay(before.client, before.start), { code: 'STALE_REQUEST' })
  assert.equal(before.starts(), 0)
  const cap = fixture()
  cap.client.request = async () => { cap.client.generation++; return { supported: true, ssoRelayVersion: 1 } }
  await assert.rejects(startZentralSsoRelay(cap.client, cap.start), { code: 'STALE_REQUEST' })
  assert.equal(cap.starts(), 0)
  const backend = fixture()
  await assert.rejects(startZentralSsoRelay(backend.client, async () => {
    backend.client.generation++; return backend.response
  }), { code: 'STALE_REQUEST' })
})
