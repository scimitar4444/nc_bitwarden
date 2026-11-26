import assert from 'node:assert/strict'
import test from 'node:test'
import { OrganizationEnrollmentAgent, encryptOrganizationKeyForMember } from '../src/services/organizationEnrollment.js'
import { bufferToB64, decryptOrgKeys, generateUserSymmetricKey, symmetricKeyToBuffer } from '../src/services/crypto.js'

function fixture() {
  const key = generateUserSymmetricKey()
  const state = { enabled: true, unlocked: true, loading: false, userId: 'owner', revision: 1,
    organizationId: 'org', organizations: [{ id: 'org', type: 0 }], organizationKeys: { org: key } }
  const calls = []; const scheduled = []; const states = []
  const member = { membershipId: 'member', accountId: 'person', subject: 'source-person',
    publicKey: 'synthetic-public', publicKeyFingerprint: 'synthetic-fingerprint' }
  const api = {
    async ensureOrganizationEnrollment() { calls.push(['ensure']); return { state: 'pending_confirmation' } },
    async getOrganizationEnrollmentQueue() { calls.push(['queue']); return { organizationId: 'org', members: [member] } },
    async confirmOrganizationEnrollment(values) { calls.push(['confirm', values]); return { confirmed: ['member'] } },
  }
  const agent = new OrganizationEnrollmentAgent({ api, context: () => state,
    onState: value => states.push(value), onEnrolled: async () => calls.push(['reload']),
    encrypt: async () => '4.synthetic-encrypted-per-user-key',
    schedule: (fn, delay) => { scheduled.push({ fn, delay }); return scheduled.length }, cancel: () => {} })
  agent.active = true
  return { agent, state, calls, api, scheduled, states, member }
}

test('unlocked owner sends only the recipient-encrypted key and verified identity tuple', async () => {
  const f = fixture(); await f.agent.tick()
  assert.deepEqual(f.calls.map(c => c[0]), ['queue', 'confirm'])
  const payload = f.calls[1][1][0]
  assert.equal(payload.key, '4.synthetic-encrypted-per-user-key')
  assert.deepEqual(Object.keys(payload).sort(), ['accountId', 'key', 'membershipId', 'publicKeyFingerprint', 'subject'])
})

test('ordinary user cannot run the administrator confirmation process', async () => {
  const f = fixture(); f.state.organizations[0].type = 2; await f.agent.tick()
  assert.deepEqual(f.calls, [])
})

test('self-enrollment waits and polls without suggesting that access is already granted', async () => {
  const f = fixture(); f.state.organizations = []; await f.agent.tick()
  assert.deepEqual(f.calls, [['ensure']]); assert.deepEqual(f.states, ['pending_confirmation'])
  assert.equal(f.scheduled[0].delay, 15_000)
})

test('completed native membership triggers normal vault sync', async () => {
  const f = fixture(); f.state.organizations = []
  f.api.ensureOrganizationEnrollment = async () => ({ state: 'enrolled' })
  await f.agent.tick(); assert.deepEqual(f.calls, [['reload']])
})

test('native two-factor requirement remains visible instead of bypassing it', async () => {
  const f = fixture(); f.state.organizations = []
  f.api.ensureOrganizationEnrollment = async () => ({ state: 'security_setup_required', requirements: ['native_two_factor'] })
  await f.agent.tick(); assert.deepEqual(f.states, ['security_setup_required'])
  assert.deepEqual(f.calls, [])
})

test('locking during RSA encryption cancels the confirmation submission', async () => {
  const f = fixture()
  f.agent.encrypt = async () => { f.state.unlocked = false; return '4.wrapped' }
  await f.agent.tick(); assert.deepEqual(f.calls.map(c => c[0]), ['queue'])
  assert.equal(f.scheduled.length, 0)
})

test('account revision change after self-request cannot reload another vault', async () => {
  const f = fixture(); f.state.organizations = []
  f.api.ensureOrganizationEnrollment = async () => { f.state.revision++; return { state: 'enrolled' } }
  await f.agent.tick(); assert.deepEqual(f.calls, [])
})

test('disabled locked loading and sessionless contexts never call enrollment endpoints', async () => {
  for (const change of [{ enabled: false }, { unlocked: false }, { loading: true }, { userId: '' }]) {
    const f = fixture(); Object.assign(f.state, change); await f.agent.tick(); assert.deepEqual(f.calls, [])
  }
})

test('queue for a different organization is never encrypted or confirmed', async () => {
  const f = fixture(); f.api.getOrganizationEnrollmentQueue = async () => ({ organizationId: 'foreign', members: [f.member] })
  await f.agent.tick(); assert.deepEqual(f.calls, [])
})

test('owner client encrypts a real organization key that only the target private key can unwrap', async () => {
  const pair = await crypto.subtle.generateKey({ name: 'RSA-OAEP', modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-1' }, true, ['encrypt', 'decrypt'])
  const publicKey = bufferToB64(await crypto.subtle.exportKey('spki', pair.publicKey))
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(publicKey)))
  const publicKeyFingerprint = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('')
  const organizationKey = generateUserSymmetricKey()
  const wrapped = await encryptOrganizationKeyForMember(organizationKey, { publicKey, publicKeyFingerprint })
  assert.ok(wrapped.startsWith('4.'))
  const recovered = await decryptOrgKeys([{ Id: 'org', Key: wrapped }], pair.privateKey)
  assert.deepEqual(new Uint8Array(symmetricKeyToBuffer(recovered.org)), new Uint8Array(symmetricKeyToBuffer(organizationKey)))
  await assert.rejects(encryptOrganizationKeyForMember(organizationKey, { publicKey, publicKeyFingerprint: '0'.repeat(64) }), /PUBLIC_KEY_CHANGED/)
})

test('browser timer adapters preserve the Window receiver when scheduling and stopping polls', async () => {
  const originalSchedule = globalThis.setTimeout
  const originalCancel = globalThis.clearTimeout
  const scheduled = []; const cancelled = []
  const requireWindowReceiver = receiver => {
    // Model WebIDL timers: calling a native timer as an agent method is invalid.
    assert.ok(receiver === undefined || receiver === globalThis, 'Illegal invocation: timer receiver must be Window')
  }
  globalThis.setTimeout = function (callback, delay) {
    requireWindowReceiver(this)
    scheduled.push({ callback, delay })
    return scheduled.length
  }
  globalThis.clearTimeout = function (timer) {
    requireWindowReceiver(this)
    cancelled.push(timer)
  }
  try {
    const f = fixture()
    f.api.getOrganizationEnrollmentQueue = async () => ({ organizationId: 'org', members: [] })
    const agent = new OrganizationEnrollmentAgent({ api: f.api, context: () => f.state })
    agent.active = true
    await agent.tick()
    assert.equal(scheduled.length, 1)
    assert.equal(scheduled[0].delay, 60_000)
    agent.stop()
    assert.deepEqual(cancelled, [1])
    assert.equal(agent.timer, null)
  } finally {
    globalThis.setTimeout = originalSchedule
    globalThis.clearTimeout = originalCancel
  }
})
