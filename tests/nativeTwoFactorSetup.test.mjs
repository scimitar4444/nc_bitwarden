import assert from 'node:assert/strict'
import test from 'node:test'
import { NativeTwoFactorSetup } from '../src/services/nativeTwoFactorSetup.js'

const SECRET = 'A'.repeat(32)
function fixture() {
  const calls = []
  const buffer = new Uint8Array(32).fill(42).buffer
  const params = { accountId: 'person', email: 'person@example.invalid', kdf: { kdf: 0, kdfIterations: 1000 } }
  const api = {
    async getOwnTwoFactorParameters() { calls.push(['parameters']); return params },
    async beginAuthenticatorSetup(hash, id) {
      calls.push(['begin', hash, id]); return { authenticator: { enabled: false, key: SECRET }, userVerificationToken: 'synthetic-bound-verification' }
    },
    async activateAuthenticator(value) { calls.push(['activate', value]) },
    async getTwoFactorRecoveryCode(hash, id) { calls.push(['recovery', hash, id]); return { code: 'SYNTHETIC-RECOVERY-CODE' } },
  }
  let current = true
  const flow = new NativeTwoFactorSetup({ api, accountId: 'person', current: () => current,
    derive: async (password, email, kdf) => { calls.push(['derive', password, email, kdf]); return buffer },
    hash: async (_key, password) => { calls.push(['hash', password]); return 'synthetic-derived-verifier' } })
  return { flow, calls, api, params, buffer, close: () => { current = false } }
}

test('setup uses verified own-account KDF and sends only a derived verifier', async () => {
  const f = fixture(); const result = await f.flow.begin('synthetic-master-password')
  assert.deepEqual(f.calls.find(c => c[0] === 'begin'), ['begin', 'synthetic-derived-verifier', 'person'])
  const uri = new URL(result.uri)
  assert.equal(uri.protocol, 'otpauth:'); assert.equal(uri.searchParams.get('secret'), SECRET)
  assert.equal(uri.searchParams.get('issuer'), 'Warden')
  assert.ok(Array.from(new Uint8Array(f.buffer)).every(v => v === 0))
  f.flow.dispose()
})

test('account change blocks derivation and authenticator generation', async () => {
  const f = fixture(); f.params.accountId = 'other'
  await assert.rejects(f.flow.begin('synthetic-password'), /ACCOUNT_CHANGED/)
  assert.deepEqual(f.calls, [['parameters']])
})

test('missing KDF is rejected rather than using a guessed default', async () => {
  const f = fixture(); delete f.params.kdf.kdfIterations
  await assert.rejects(f.flow.begin('synthetic-password'), /MISSING_ACCOUNT_KDF/)
  assert.deepEqual(f.calls, [['parameters']])
})

test('locking during derivation prevents sending a password verifier', async () => {
  const f = fixture(); f.flow.derive = async () => { f.close(); return f.buffer }
  assert.equal(await f.flow.begin('synthetic-password'), null)
  assert.equal(f.calls.some(c => c[0] === 'begin'), false)
  assert.ok(Array.from(new Uint8Array(f.buffer)).every(v => v === 0))
})

test('activation and recovery use the same verified account and then erase protected state', async () => {
  const f = fixture(); await f.flow.begin('synthetic-password')
  assert.equal(await f.flow.activate('123456'), 'SYNTHETIC-RECOVERY-CODE')
  assert.deepEqual(f.calls.find(c => c[0] === 'activate')[1], {
    key: SECRET, token: '123456', userVerificationToken: 'synthetic-bound-verification', accountId: 'person',
  })
  assert.deepEqual(f.calls.find(c => c[0] === 'recovery'), ['recovery', 'synthetic-derived-verifier', 'person'])
  assert.equal(f.flow.masterHash, ''); assert.equal(f.flow.secret, ''); assert.equal(f.flow.verification, '')
})

test('failed recovery fetch does not repeat successful authenticator activation', async () => {
  const f = fixture(); await f.flow.begin('synthetic-password')
  const original = f.api.getTwoFactorRecoveryCode
  f.api.getTwoFactorRecoveryCode = async () => { throw new Error('temporary') }
  await assert.rejects(f.flow.activate('123456'), /temporary/)
  assert.equal(f.flow.activated, true)
  f.api.getTwoFactorRecoveryCode = original
  assert.equal(await f.flow.recovery(), 'SYNTHETIC-RECOVERY-CODE')
  assert.equal(f.calls.filter(c => c[0] === 'activate').length, 1)
  assert.equal(f.flow.masterHash, '')
})

test('an existing authenticator is not replaced while retrieving recovery information', async () => {
  const f = fixture(); f.api.beginAuthenticatorSetup = async () => ({ authenticator: { enabled: true, key: SECRET } })
  const result = await f.flow.begin('synthetic-password')
  assert.equal(result.alreadyEnabled, true); assert.equal(result.uri, undefined)
  assert.equal(result.recoveryCode, 'SYNTHETIC-RECOVERY-CODE')
  assert.equal(f.calls.some(c => c[0] === 'activate'), false)
})

test('closing clears pending setup and prevents late credential requests', async () => {
  const f = fixture(); await f.flow.begin('synthetic-password'); f.flow.dispose()
  assert.equal(f.flow.masterHash, ''); assert.equal(f.flow.secret, ''); assert.equal(f.flow.verification, '')
  const count = f.calls.length; assert.equal(await f.flow.begin('synthetic-password'), null)
  await assert.rejects(f.flow.activate('123456'), /INVALID_AUTHENTICATOR_CODE/)
  assert.equal(f.calls.length, count)
})

test('malformed confirmation codes never reach the native activation endpoint', async () => {
  const f = fixture(); await f.flow.begin('synthetic-password')
  for (const code of ['12345', '1234567', 'ABCDEF']) await assert.rejects(f.flow.activate(code), /INVALID_AUTHENTICATOR_CODE/)
  assert.equal(f.calls.some(c => c[0] === 'activate'), false)
  f.flow.dispose()
})
