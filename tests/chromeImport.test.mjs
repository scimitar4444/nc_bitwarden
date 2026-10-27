import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { CHROME_CSV_MAX_BYTES, parseChromeCsv, readChromeCsvFile } from '../src/services/chromeCsv.js'
import {
  acknowledgeChromeImport, hasInterruptedChromeImport, personalImportSnapshot, personalSnapshotReader, prepareChromeImport,
} from '../src/services/chromeImport.js'
import { encryptString, generateUserSymmetricKey } from '../src/services/crypto.js'

// All credentials and domains in this suite are synthetic. No production data is used.
const accountId = '11111111-1111-4111-8111-111111111111'
const header = 'name,url,username,password,note\r\n'
const one = 'Demo CRM,https://crm.example.test,alex,synthetic-only-secret,synthetic-only-note'
const two = 'Demo Portal,https://portal.example.test,alex,synthetic-portal-secret,'
const csv = header + one + '\r\n' + two
const key = generateUserSymmetricKey()
const code = expected => error => error.code === expected && error.message === expected
const storage = () => {
  const values = new Map()
  return { values, getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, v), removeItem: k => values.delete(k) }
}

function provider() {
  const state = { id: accountId, ciphers: [], requests: [], fail: null }
  state.getSnapshot = () => personalImportSnapshot({ profile: { id: state.id }, ciphers: state.ciphers }, key, accountId)
  state.createCipher = async payload => {
    state.requests.push(payload)
    if (state.fail) return state.fail(payload)
    const cipher = { ...payload, id: `synthetic-cipher-${state.ciphers.length + 1}` }
    state.ciphers.push(cipher)
    return cipher
  }
  return state
}

async function prepare(text = csv, api = provider(), browserStorage = storage()) {
  const plan = await prepareChromeImport({
    parsed: parseChromeCsv(text), userKey: key, accountId,
    getSnapshot: api.getSnapshot, createCipher: api.createCipher, storage: browserStorage,
  })
  return { plan, api, browserStorage }
}

test('Chrome CSV handles UTF-8 BOM, reordered columns, escaped quotes, commas and multiline notes', async () => {
  const text = '\uFEFFpassword,username,name,url,note\r\n" synth, ""quoted"" ",,"Größe, Büro",https://example.test,"line 1\r\nline 2"\r\n\r\n'
  const file = { size: new TextEncoder().encode(text).length, arrayBuffer: async () => new TextEncoder().encode(text).buffer }
  const parsed = await readChromeCsvFile(file)
  assert.equal(parsed.total, 1)
  assert.equal(parsed.entries[0].name, 'Größe, Büro')
  assert.equal(parsed.entries[0].password, ' synth, "quoted" ')
  assert.equal(parsed.entries[0].username, '')
  assert.equal(parsed.entries[0].notes, 'line 1\r\nline 2')
})

test('older Chrome export without notes and modern notes alias are accepted', () => {
  assert.equal(parseChromeCsv('name,url,username,password\nDemo,https://example.test,,synthetic').entries.length, 1)
  assert.equal(parseChromeCsv('name,url,username,password,notes\nDemo,https://example.test,,synthetic,Note').entries[0].notes, 'Note')
})

test('invalid rows are reported without retaining their cell contents in the preview data', () => {
  const parsed = parseChromeCsv(header + 'Demo,javascript:alert(1),alex,synthetic,\nDemo,https://example.test,alex,,\nWrong,columns')
  assert.deepEqual(parsed.invalid, [{ row: 1, reason: 'uri' }, { row: 2, reason: 'password' }, { row: 3, reason: 'columns' }])
  assert.equal(parsed.entries.length, 0)
})

for (const [name, text, expected] of [
  ['missing headers', 'url,password\nhttps://example.test,synthetic', 'headers'],
  ['duplicate headers', 'name,url,username,password,password\na,b,c,d,e', 'headers'],
  ['ambiguous note headers', 'name,url,username,password,note,notes\na,b,c,d,e,f', 'headers'],
  ['unterminated quoted field', header + '"broken', 'format'],
  ['characters after closing quote', header + '"broken"x,a,b,c,d', 'format'],
  ['quote inside an unquoted field', header + 'a"b,a,b,c,d', 'format'],
  ['empty export', header, 'empty'],
  ['too many records', header + (one + '\n').repeat(5001), 'size'],
  ['oversized field', header + 'x'.repeat(100001), 'size'],
]) {
  test(`rejects ${name} with a value-free error`, () => assert.throws(() => parseChromeCsv(text), code(expected)))
}

test('oversized files are rejected before reading, and invalid UTF-8 is not silently replaced', async () => {
  await assert.rejects(readChromeCsvFile({ size: CHROME_CSV_MAX_BYTES + 1, arrayBuffer: () => { throw new Error('must not read') } }), code('size'))
  await assert.rejects(readChromeCsvFile({ size: 1, arrayBuffer: async () => new Uint8Array([255]).buffer }), code('encoding'))
})

test('Android app URIs are converted without accepting executable or credential-bearing URLs', () => {
  assert.equal(parseChromeCsv('name,url,username,password\nApp,android://signature@com.example.app/,alex,synthetic').entries[0].url, 'androidapp://com.example.app')
  assert.equal(parseChromeCsv('name,url,username,password\nApp,https://user:secret@example.test,alex,synthetic').invalid[0].reason, 'uri')
})

test('new Chrome user flow: local CSV -> preview -> encrypted personal entries -> refreshed decrypted vault', async () => {
  const { plan, api, browserStorage } = await prepare()
  assert.equal(api.requests.length, 0)
  assert.equal(browserStorage.values.size, 0)
  assert.equal(plan.view().counts.ready, 2)
  const preview = JSON.stringify(plan.view())
  assert.ok(!preview.includes('synthetic-only-secret') && !preview.includes('synthetic-only-note'))
  assert.ok(!preview.includes('"password"'))
  await plan.run()
  assert.equal(plan.view().counts.imported, 2)
  assert.equal(browserStorage.values.size, 0)
  for (const payload of api.requests) {
    assert.equal(payload.encryptedFor, accountId)
    assert.equal(payload.organizationId, null)
    assert.equal(payload.folderId, null)
    assert.equal(payload.collectionIds, undefined)
    assert.ok(payload.login.password.startsWith('2.'))
    const wire = JSON.stringify(payload)
    assert.ok(!wire.includes('synthetic-') && !wire.includes('example.test') && !wire.includes('"alex"'))
  }
  const loaded = await api.getSnapshot()
  assert.equal(loaded[0].name, 'Demo CRM')
  assert.equal(loaded[0].login.password, 'synthetic-only-secret')
  assert.equal(loaded[0].notes, 'synthetic-only-note')
  const second = await prepare(csv, api, browserStorage)
  assert.equal(second.plan.view().counts.duplicate, 2)
  assert.equal(second.plan.view().counts.ready, 0)
  await second.plan.run()
  assert.equal(api.requests.length, 2)
})

test('duplicate CSV credentials are skipped even when titles or notes differ', async () => {
  const { plan, api } = await prepare(header + one + '\n' + one.replace('Demo CRM', 'Other title').replace('synthetic-only-note', 'Other note'))
  assert.equal(plan.view().counts.duplicate, 1)
  await plan.run()
  assert.equal(api.requests.length, 1)
})

test('existing changed-password and trashed logins require review and are never overwritten', async () => {
  const { api } = await prepare()
  const first = await prepare(header + one, api)
  await first.plan.run()
  const changed = await prepare(header + one.replace('synthetic-only-secret', 'different-synthetic-secret'), api)
  assert.equal(changed.plan.view().rows[0].reason, 'changed')
  api.ciphers[0].deletedDate = '2026-10-27T00:00:00Z'
  const trashed = await prepare(header + one, api)
  assert.equal(trashed.plan.view().rows[0].reason, 'trash')
  assert.equal(api.requests.length, 1)
})

test('a new vault sync immediately before writing catches entries added since the preview', async () => {
  const { plan, api } = await prepare()
  const other = await prepare(csv, api)
  await other.plan.run()
  await plan.run()
  assert.equal(plan.view().counts.duplicate, 2)
  assert.equal(api.requests.length, 2)
})

test('organization entries never receive imports and are not decrypted with the personal key', async () => {
  const api = provider()
  api.ciphers.push({ organizationId: 'synthetic-organization', type: 1, name: 'not-a-personal-cipher' })
  const { plan } = await prepare(header + one, api)
  await plan.run()
  assert.equal(api.requests[0].organizationId, null)
  assert.equal(plan.view().counts.imported, 1)
})

test('account switches between preview and import fail closed without any writes', async () => {
  const { plan, api } = await prepare()
  api.id = 'different-account'
  await assert.rejects(plan.run(), code('account'))
  assert.equal(api.requests.length, 0)
})

test('the snapshot reader remains bound to its original account/key, including while a read is pending', async () => {
  let binding = { accountId, userKey: key }
  const getBinding = () => binding
  const reader = personalSnapshotReader({ sync: async () => ({ profile: { id: accountId }, ciphers: [] }), getBinding })
  binding = { accountId: 'different-account', userKey: key }
  await assert.rejects(reader(), code('account'))
  binding = { accountId, userKey: key }
  const pendingReader = personalSnapshotReader({ sync: async () => {
    binding = { accountId, userKey: generateUserSymmetricKey() }
    return { profile: { id: accountId }, ciphers: [] }
  }, getBinding })
  await assert.rejects(pendingReader(), code('account'))
})

test('concurrent imports and repeated clicks cannot send a second batch', async () => {
  const api = provider()
  let release
  let entered
  const gate = new Promise(resolve => { release = resolve })
  const started = new Promise(resolve => { entered = resolve })
  api.createCipher = async payload => { api.requests.push(payload); entered(); await gate; return { id: 'synthetic-id' } }
  const a = await prepare(header + one, api)
  const b = await prepare(header + one, api)
  const running = a.plan.run()
  await started
  await assert.rejects(a.plan.run(), code('busy'))
  await assert.rejects(b.plan.run(), code('busy'))
  release()
  await running
  await assert.rejects(a.plan.run(), code('busy'))
  assert.equal(api.requests.length, 1)
})

test('known validation failures are counted separately and do not expose provider error text', async () => {
  const api = provider()
  api.fail = async () => {
    if (api.requests.length === 1) throw { response: { status: 422, data: { message: 'synthetic-sensitive-response' } } }
    return { id: 'synthetic-id' }
  }
  const { plan } = await prepare(csv, api)
  await plan.run()
  assert.equal(plan.view().counts.failed, 1)
  assert.equal(plan.view().counts.imported, 1)
  assert.ok(!JSON.stringify(plan.view()).includes('synthetic-sensitive-response'))
})

for (const status of [401, 403, 429]) {
  test(`HTTP ${status} stops further writes, without silently retrying`, async () => {
    const { plan, api, browserStorage } = await prepare()
    api.fail = async () => { throw { response: { status } } }
    await plan.run()
    assert.equal(api.requests.length, 1)
    assert.equal(plan.view().counts.failed, 1)
    assert.equal(plan.view().counts.notImported, 1)
    assert.equal(browserStorage.values.size, 0)
  })
}

test('a lost acknowledgement persists a value-free marker and blocks re-import until explicit review', async () => {
  const { plan, api, browserStorage } = await prepare()
  api.fail = async payload => {
    api.ciphers.push({ ...payload, id: 'synthetic-saved-before-disconnect' })
    throw new Error('synthetic-only-secret')
  }
  await plan.run()
  assert.equal(api.requests.length, 1)
  assert.equal(plan.view().counts.unknown, 1)
  assert.equal(plan.view().counts.notImported, 1)
  assert.equal(hasInterruptedChromeImport(browserStorage, accountId), true)
  assert.ok(!JSON.stringify([...browserStorage.values]).includes('synthetic'))
  await assert.rejects(prepare(csv, api, browserStorage), code('interrupted'))
  await acknowledgeChromeImport({ storage: browserStorage, accountId, getSnapshot: api.getSnapshot })
  const resumed = await prepare(csv, api, browserStorage)
  assert.equal(resumed.plan.view().counts.duplicate, 1)
  assert.equal(resumed.plan.view().counts.ready, 1)
})

test('an incomplete create response is uncertain, not success or a retry', async () => {
  const { plan, api, browserStorage } = await prepare()
  api.fail = async () => ({})
  await plan.run()
  assert.equal(plan.view().counts.unknown, 1)
  assert.equal(api.requests.length, 1)
  assert.equal(hasInterruptedChromeImport(browserStorage, accountId), true)
})

test('stopping waits for the current confirmed write and leaves remaining records unsent', async () => {
  const { plan, api, browserStorage } = await prepare()
  await plan.run(view => { if (view.counts.imported === 1) plan.cancel() })
  assert.equal(api.requests.length, 1)
  assert.equal(plan.view().counts.notImported, 1)
  assert.equal(plan.view().stopped, 'cancelled')
  assert.equal(browserStorage.values.size, 0)
})

test('unavailable browser storage blocks import before a write', async () => {
  const api = provider()
  await assert.rejects(prepare(csv, api, { getItem() { throw new Error('denied') } }), code('storage'))
  assert.equal(api.requests.length, 0)
})

test('a write-marker storage failure after preview prevents all provider writes', async () => {
  const api = provider()
  const state = storage()
  const { plan } = await prepare(csv, api, state)
  state.setItem = () => { throw new Error('not persisted') }
  await assert.rejects(plan.run(), code('storage'))
  assert.equal(api.requests.length, 0)
})

test('closing an active dialog lets only the current write finish, without further writes', async () => {
  const { plan, api } = await prepare()
  await plan.run(view => { if (view.counts.imported === 1) plan.dispose() })
  assert.equal(api.requests.length, 1)
  assert.equal(plan.view().counts.notImported, 1)
})

test('normal URL serialization still recognizes the same existing login', async () => {
  const { plan, api } = await prepare(header + one)
  await plan.run()
  const again = await prepare(header + one.replace('https://crm.example.test', 'https://CRM.example.test/'), api)
  assert.equal(again.plan.view().counts.duplicate, 1)
})

test('an interrupted marker cannot be acknowledged through a failed vault sync', async () => {
  const browserStorage = storage()
  browserStorage.setItem(`nc_bitwarden:chrome-import-pending:${accountId}`, '{"version":1}')
  await assert.rejects(acknowledgeChromeImport({ storage: browserStorage, accountId, getSnapshot: async () => { throw new Error('offline') } }), code('snapshot'))
  assert.equal(hasInterruptedChromeImport(browserStorage, accountId), true)
})

for (const status of [408, 500, 502]) {
  test(`HTTP ${status} is treated as uncertain, never blindly retried`, async () => {
    const { plan, api, browserStorage } = await prepare()
    api.fail = async () => { throw { response: { status } } }
    await plan.run()
    assert.equal(api.requests.length, 1)
    assert.equal(plan.view().counts.unknown, 1)
    assert.equal(hasInterruptedChromeImport(browserStorage, accountId), true)
  })
}

test('snapshot errors and undecryptable personal items block import rather than bypass duplicate checks', async () => {
  const api = provider()
  api.getSnapshot = async () => { throw { response: { status: 401, data: 'sensitive provider response' } } }
  await assert.rejects(prepare(csv, api), code('session'))
  await assert.rejects(personalImportSnapshot({ profile: { id: accountId }, ciphers: null }, key, accountId), code('snapshot'))
  const encrypted = await encryptString('synthetic', key.encKey, key.macKey)
  // Tampering prevents decryption; the existing crypto service marks this read-only.
  const broken = encrypted.slice(0, -2) + 'AA'
  await assert.rejects(personalImportSnapshot({ profile: { id: accountId }, ciphers: [{ type: 1, name: broken }] }, key, accountId), code('snapshot'))
})

test('the six-record browser fixture imports two logins and skips repeats, conflicts and invalid rows', async () => {
  const text = await readFile(new URL('./fixtures/chrome-import-example.csv', import.meta.url), 'utf8')
  const api = provider()
  const seed = await prepare(header
    + 'Existing,https://vorhanden.example.test,alex.test,not-a-real-password-3,\n'
    + 'Conflict,https://konflikt.example.test,alex.test,not-a-real-password-old,', api)
  await seed.plan.run()
  api.requests.length = 0

  const { plan, browserStorage } = await prepare(text, api)
  assert.deepEqual(plan.view().counts, {
    ready: 2, duplicate: 2, conflict: 1, invalid: 1,
    imported: 0, failed: 0, unknown: 0, notImported: 0,
  })
  await plan.run()
  assert.equal(api.requests.length, 2)
  assert.equal(plan.view().counts.imported, 2)
  assert.equal((await api.getSnapshot()).length, 4)
  const repeated = await prepare(text, api, browserStorage)
  assert.equal(repeated.plan.view().counts.ready, 0)
  assert.equal(repeated.plan.view().counts.duplicate, 4)
  await repeated.plan.run()
  assert.equal(api.requests.length, 2)
})
