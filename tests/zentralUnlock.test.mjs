import assert from 'node:assert/strict'
import test from 'node:test'
import { generateEncryptedRsaKeyPair, generateUserSymmetricKey } from '../src/services/crypto.js'
import {
  decodeZentralKey, encodeZentralKey, eraseZentralKey, getZentralUnlockClient,
  tryZentralResume, tryZentralUnlock, ZentralUnlockClient, ZENTRAL_ENTRY_URL, ZENTRAL_LOCK_EVENT,
} from '../src/services/zentralUnlock.js'

function fixture(options = {}) {
  const view = new EventTarget()
  view.location = { href: ZENTRAL_ENTRY_URL }
  view.document = new EventTarget()
  view.document.visibilityState = 'visible'
  view.top = view
  const requests = []
  view.MissionLebenWarden = { postMessage: raw => requests.push(JSON.parse(raw)) }
  const client = new ZentralUnlockClient({ view, enabled: true, timeoutMs: 100, ...options })
  const reply = (request, result, extras = {}) => view.MissionLebenWarden.onmessage({
    data: JSON.stringify({ version: 1, requestId: request.requestId, ok: true, result, ...extras }),
  })
  return { view, client, requests, reply }
}

test('prototype stays off without explicit build flag', () => {
  assert.equal(getZentralUnlockClient(), null)
  const f = fixture({ enabled: false })
  assert.equal(f.client.available, false)
  assert.equal(f.view.MissionLebenWarden.onmessage, undefined)
})

test('64-byte enc||mac format round-trips and rejects noncanonical encodings', () => {
  const key = generateUserSymmetricKey()
  const value = encodeZentralKey(key)
  assert.equal(value.length, 86)
  const decoded = decodeZentralKey(value)
  assert.deepEqual(decoded, key)
  for (const invalid of ['', value + '=', value.slice(0, -1), [], value.slice(0, -1) + '!']) {
    assert.throws(() => decodeZentralKey(invalid), { code: 'INVALID_REQUEST' })
  }
  eraseZentralKey(decoded)
  assert.equal(new Uint8Array(decoded.encKey).some(Boolean), false)
  assert.equal(new Uint8Array(decoded.macKey).some(Boolean), false)
  assert.notDeepEqual(decoded, key)
})

for (const url of [
  'http://nextcloud.mission-leben.de/apps/nc_bitwarden/',
  'https://nextcloud.mission-leben.de.evil.test/apps/nc_bitwarden/',
  'https://nextcloud.mission-leben.de/apps/files/',
  ZENTRAL_ENTRY_URL + '?account=claimed', ZENTRAL_ENTRY_URL + '#other',
]) test(`bridge rejects an unapproved URL: ${url}`, async () => {
  const f = fixture(); f.view.location.href = url
  await assert.rejects(f.client.request('unlock'), { code: 'UNSUPPORTED' })
  assert.equal(f.requests.length, 0)
})

test('bridge never operates in an iframe', async () => {
  const f = fixture(); f.view.top = {}
  await assert.rejects(f.client.request('unlock'), { code: 'UNSUPPORTED' })
  assert.equal(f.requests.length, 0)
})

test('exact protocol and no client-side account assertion', async () => {
  const f = fixture(); const pending = f.client.request('status')
  const request = f.requests[0]
  assert.deepEqual(Object.keys(request), ['version', 'requestId', 'operation'])
  assert.match(request.requestId, /^[0-9a-f-]{36}$/)
  f.reply(request, { bound: false, requiresRelink: false })
  assert.deepEqual(await pending, { bound: false, requiresRelink: false })
})

test('capability extension accepts only absent, zero or protocol-one relay version', async () => {
  for (const result of [{ supported: true }, { supported: true, ssoRelayVersion: 0 }, { supported: true, ssoRelayVersion: 1 }]) {
    const f = fixture(); const pending = f.client.request('capabilities')
    f.reply(f.requests[0], result)
    assert.deepEqual(await pending, result)
  }
  for (const result of [{ supported: true, ssoRelayVersion: '1' }, { supported: true, ssoRelayVersion: true }, { supported: true, ssoRelayVersion: 2 }, { supported: true, ssoRelayVersion: 1, url: 'https://unexpected.test' }]) {
    const f = fixture(); const pending = f.client.request('capabilities')
    f.reply(f.requests[0], result)
    await assert.rejects(pending, { code: 'INVALID_REQUEST' })
  }
})

for (const result of [{ bound: true }, { bound: true, requiresRelink: false, userKey: 'forbidden' }]) {
  test('malformed status or unexpected key is rejected', async () => {
    const f = fixture(); const pending = f.client.request('status')
    f.reply(f.requests[0], result)
    await assert.rejects(pending, { code: 'INVALID_REQUEST' })
  })
}

test('wrong protocol version and oversized response are rejected', async () => {
  for (const extras of [{ version: 2 }, { padding: 'x'.repeat(5000) }]) {
    const f = fixture(); const pending = f.client.request('status')
    f.reply(f.requests[0], { bound: false, requiresRelink: false }, extras)
    await assert.rejects(pending, { code: 'INVALID_REQUEST' })
  }
})

test('unknown error text cannot expose provider or native details', async () => {
  const f = fixture(); const pending = f.client.request('unlock')
  f.view.MissionLebenWarden.onmessage({ data: JSON.stringify({
    version: 1, requestId: f.requests[0].requestId, ok: false,
    error: { code: 'synthetic-private-provider-error' },
  }) })
  await assert.rejects(pending, { code: 'INTERNAL_ERROR', message: 'INTERNAL_ERROR' })
})

test('a response from another request is ignored', async () => {
  const f = fixture(); const pending = f.client.request('capabilities')
  f.reply({ requestId: crypto.randomUUID() }, { supported: true })
  assert.equal(f.client.pending.size, 1)
  f.reply(f.requests[0], { supported: true })
  assert.deepEqual(await pending, { supported: true })
})

for (const event of ['pagehide', ZENTRAL_LOCK_EVENT, 'visibilitychange', 'dispose']) {
  test(`late key response is discarded after ${event}`, async () => {
    const f = fixture(); const pending = f.client.request('unlock')
    if (event === 'dispose') f.client.dispose()
    else if (event === 'visibilitychange') {
      f.view.document.visibilityState = 'hidden'
      f.view.document.dispatchEvent(new Event(event))
    } else f.view.dispatchEvent(new Event(event))
    await assert.rejects(pending, { code: 'STALE_REQUEST' })
    if (event !== 'dispose') f.reply(f.requests[0], { userKey: encodeZentralKey(generateUserSymmetricKey()) })
    assert.equal(f.client.pending.size, 0)
  })
}

test('URL change while waiting invalidates reply', async () => {
  const f = fixture(); const pending = f.client.request('unlock')
  f.view.location.href += '?changed=true'
  f.reply(f.requests[0], { userKey: encodeZentralKey(generateUserSymmetricKey()) })
  await assert.rejects(pending, { code: 'STALE_REQUEST' })
})

test('timeout rejects without leaving a pending key operation', async () => {
  const f = fixture({ timeoutMs: 1 })
  await assert.rejects(f.client.request('unlock'), { code: 'CONTEXT_EXPIRED' })
  assert.equal(f.client.pending.size, 0)
})

test('keys are accepted only for enroll, not arbitrary operations', async () => {
  const f = fixture(); const key = generateUserSymmetricKey()
  await assert.rejects(f.client.request('enroll'), { code: 'INVALID_REQUEST' })
  await assert.rejects(f.client.request('unlock', key), { code: 'INVALID_REQUEST' })
  await assert.rejects(f.client.request('prepare'), { code: 'INVALID_REQUEST' })
  const pending = f.client.request('enroll', key)
  assert.equal(f.requests[0].userKey, encodeZentralKey(key))
  f.reply(f.requests[0], { bound: true }); assert.deepEqual(await pending, { bound: true })
})

const vaultKey = generateUserSymmetricKey()
const rsa = await generateEncryptedRsaKeyPair(vaultKey)
const encryptedSync = { Profile: { PrivateKey: rsa.encryptedPrivateKey } }
function autoFixture({ key = vaultKey, bound = true, relink = false } = {}) {
  const f = fixture()
  f.view.MissionLebenWarden.postMessage = raw => {
    const request = JSON.parse(raw); f.requests.push(request)
    queueMicrotask(() => {
      if (request.operation === 'unlock' && (!bound || relink)) {
        f.view.MissionLebenWarden.onmessage({ data: JSON.stringify({ version: 1,
          requestId: request.requestId, ok: false,
          error: { code: relink ? 'KEY_REVISION_CHANGED' : 'NOT_BOUND' },
        }) })
      } else {
        f.reply(request, request.operation === 'status'
          ? { bound, requiresRelink: relink } : { userKey: encodeZentralKey(key) })
      }
    })
  }
  return f
}

test('existing native binding opens only after encrypted profile authenticates the key', async () => {
  const f = autoFixture(); let reads = 0
  const result = await tryZentralUnlock(f.client, async () => { reads++; return encryptedSync })
  assert.deepEqual(result.masterKey, vaultKey)
  assert.equal(result.initialSync, encryptedSync)
  assert.equal(reads, 1)
  assert.deepEqual(f.requests.map(r => r.operation), ['unlock'])
  assert.equal('userKey' in f.requests[0], false)
})

for (const opts of [{ bound: false }, { relink: true }]) {
  test('missing or changed native binding falls back without returning a key or syncing', async () => {
    const f = autoFixture(opts)
    assert.equal(await tryZentralUnlock(f.client, async () => { throw Error('Must not sync') }), null)
    assert.deepEqual(f.requests.map(r => r.operation), ['unlock'])
  })
}

test('trust/session/context failures never become a successful native unlock or invoke sync', async () => {
  for (const code of ['SESSION_LOCKED', 'ACCOUNT_MISMATCH', 'CONTEXT_UNAVAILABLE', 'STALE_REQUEST']) {
    const client = { available: true, generation: 0,
      async request(operation) { assert.equal(operation, 'unlock'); throw Object.assign(new Error('synthetic'), { code }) } }
    await assert.rejects(tryZentralUnlock(client, async () => { throw Error('Must not sync') }), { code })
  }
})

test('wrong stored key cannot open another vault or degrade it into read-only', async () => {
  const f = autoFixture({ key: generateUserSymmetricKey() })
  await assert.rejects(tryZentralUnlock(f.client, async () => encryptedSync), { code: 'KEY_REVISION_CHANGED' })
})

test('lock while validating encrypted profile prevents a late unlock', async () => {
  const f = autoFixture()
  await assert.rejects(tryZentralUnlock(f.client, async () => {
    f.view.dispatchEvent(new Event(ZENTRAL_LOCK_EVENT)); return encryptedSync
  }), { code: 'STALE_REQUEST' })
})

const resumeAgent = 'SyntheticWebView MissionLebenWardenRelay/1 MissionLebenWardenResume/1'
function resumeFixture() {
  const f = autoFixture()
  f.client.resumeEnabled = true
  f.view.navigator = { userAgent: resumeAgent }
  return f
}

test('resume stays disabled without its own build opt-in, exact version markers and an approved top document', async () => {
  const f = resumeFixture()
  f.client.resumeEnabled = false
  assert.equal(f.client.resumeAvailable, false)
  await assert.rejects(f.client.request('resume'), { code: 'UNSUPPORTED' })
  f.client.resumeEnabled = true
  for (const agent of [undefined, false, '', 'MissionLebenWardenResume/1', 'MissionLebenWardenRelay/1',
    resumeAgent.replace('Resume/1', 'Resume/2'), resumeAgent.replace('Relay/1', 'Relay/0'),
    resumeAgent + ' MissionLebenWardenResume/1', resumeAgent + ' MissionLebenWardenResume/2',
    resumeAgent + ' MissionLebenWardenRelay/2', resumeAgent.replace('Resume/1', 'Resume/10')]) {
    f.view.navigator.userAgent = agent
    assert.equal(f.client.resumeAvailable, false)
    await assert.rejects(f.client.request('resume'), { code: 'UNSUPPORTED' })
  }
  f.view.navigator.userAgent = resumeAgent
  for (const url of [ZENTRAL_ENTRY_URL + '?sso=complete', ZENTRAL_ENTRY_URL + '?sso=', ZENTRAL_ENTRY_URL + '#other',
    'https://nextcloud.mission-leben.de/apps/files/', 'https://other.test/apps/nc_bitwarden/']) {
    f.view.location.href = url
    assert.equal(f.client.resumeAvailable, false)
    await assert.rejects(f.client.request('resume'), { code: 'UNSUPPORTED' })
  }
  f.view.location.href = ZENTRAL_ENTRY_URL
  f.view.top = {}
  assert.equal(f.client.resumeAvailable, false)
  f.view.top = f.view
  f.client.enabled = false
  assert.equal(f.client.resumeAvailable, false)
  assert.equal(f.requests.length, 0)
})

test('resume sends no identity or key assertion and opens only after the current RSA profile authenticates the returned key', async () => {
  const f = resumeFixture(); let reads = 0
  const opened = await tryZentralResume(f.client, async () => { reads++; return encryptedSync })
  assert.equal(reads, 1)
  assert.deepEqual(opened.masterKey, vaultKey)
  assert.equal(opened.initialSync, encryptedSync)
  assert.equal(f.requests.length, 1)
  assert.equal(f.requests[0].operation, 'resume')
  assert.deepEqual(Object.keys(f.requests[0]), ['version', 'requestId', 'operation'])
  eraseZentralKey(opened.masterKey)
  await assert.rejects(f.client.request('resume', vaultKey), { code: 'INVALID_REQUEST' })
})

test('new resume operation keeps exact response schemas and unchanged capability replies', async () => {
  for (const result of [{}, { userKey: encodeZentralKey(vaultKey), bound: true }, { userKey: 'invalid' }]) {
    const f = fixture({ resumeEnabled: true }); f.view.navigator = { userAgent: resumeAgent }
    const pending = f.client.request('resume')
    f.reply(f.requests[0], result)
    await assert.rejects(pending, { code: 'INVALID_REQUEST' })
  }
  const f = fixture({ resumeEnabled: true }); f.view.navigator = { userAgent: resumeAgent }
  const pending = f.client.request('capabilities')
  f.reply(f.requests[0], { supported: true, ssoRelayVersion: 1, sessionResumeVersion: 1 })
  await assert.rejects(pending, { code: 'INVALID_REQUEST' })
})

test('denied/unavailable application access and absent native support cannot trigger sync or release a resume key', async () => {
  for (const code of ['APP_ACCESS_DENIED', 'APP_ACCESS_UNAVAILABLE', 'UNSUPPORTED', 'SESSION_LOCKED', 'CONTEXT_UNAVAILABLE']) {
    const f = fixture({ resumeEnabled: true }); f.view.navigator = { userAgent: resumeAgent }
    const pending = tryZentralResume(f.client, async () => { throw Error('Must not sync') })
    f.view.MissionLebenWarden.onmessage({ data: JSON.stringify({ version: 1, requestId: f.requests[0].requestId,
      ok: false, error: { code } }) })
    await assert.rejects(pending, { code, message: code })
  }
  assert.equal(await tryZentralResume({ resumeAvailable: false }, () => { throw Error('Must not sync') }), null)
})

test('a resume key cannot open the wrong account profile or survive a lifecycle change during sync', async () => {
  const wrong = resumeFixture()
  const otherRsa = await generateEncryptedRsaKeyPair(generateUserSymmetricKey())
  await assert.rejects(tryZentralResume(wrong.client, async () => ({ Profile: { PrivateKey: otherRsa.encryptedPrivateKey } })), { code: 'KEY_REVISION_CHANGED' })
  const missing = resumeFixture()
  await assert.rejects(tryZentralResume(missing.client, async () => ({ Profile: {} })), { code: 'CONTEXT_UNAVAILABLE' })
  const locked = resumeFixture()
  await assert.rejects(tryZentralResume(locked.client, async () => {
    locked.view.dispatchEvent(new Event(ZENTRAL_LOCK_EVENT)); return encryptedSync
  }), { code: 'STALE_REQUEST' })
})
