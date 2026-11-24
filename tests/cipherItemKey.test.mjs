import assert from 'node:assert/strict'
import test from 'node:test'
import {
  cipherEncryptionKey, cipherKeyForSave, decryptCipher, decryptEncString,
  decryptFileData, decryptSymmetricKey, encryptBuffer, encryptFileData,
  encryptString, encryptSymmetricKey, generateUserSymmetricKey, symmetricKeyToBuffer,
} from '../src/services/crypto.js'

const owner = generateUserSymmetricKey()
const destination = generateUserSymmetricKey()
const itemKey = generateUserSymmetricKey()
const attachmentKey = generateUserSymmetricKey()
const encrypt = (text, key = itemKey) => encryptString(text, key.encKey, key.macKey)

async function fixture(organizationId = null) {
  return {
    Id: 'synthetic-keyed-item', OrganizationId: organizationId, Type: 1,
    Key: await encryptSymmetricKey(itemKey, owner),
    Name: await encrypt('Synthetic Office Partner'), Notes: await encrypt('Note'),
    Login: { Username: await encrypt('Synthetic user'), Password: await encrypt('Synthetic password'),
      Totp: await encrypt('synthetic-totp'), Uris: [{ Uri: await encrypt('https://example.test'), Match: 1 }] },
    Fields: [{ Type: 1, Name: await encrypt('Private field'), Value: await encrypt('Synthetic value') }],
    PasswordHistory: [{ Password: await encrypt('Synthetic old password'), LastUsedDate: '2026-11-01T00:00:00Z' }],
    Edit: true, ViewPassword: true,
  }
}

for (const organizationId of [null, 'synthetic-org']) {
  test(`per-item key decrypts ${organizationId ? 'shared' : 'personal'} names and every protected field`, async () => {
    const raw = await fixture(organizationId)
    await assert.rejects(decryptEncString(raw.Name, owner.encKey, owner.macKey))
    const item = await decryptCipher(raw, owner, { 'synthetic-org': owner })
    assert.equal(item.name, 'Synthetic Office Partner')
    assert.equal(item.notes, 'Note'); assert.equal(item.login.username, 'Synthetic user')
    assert.equal(item.login.password, 'Synthetic password'); assert.equal(item.login.totp, 'synthetic-totp')
    assert.equal(item.login.uris[0].uri, 'https://example.test')
    assert.equal(item.fields[0].value, 'Synthetic value')
    assert.equal(item.passwordHistory[0].password, 'Synthetic old password')
    assert.equal(item.decryptionFailed, false); assert.equal(item.edit, true)
    assert.equal(item.encryptedItemKey, raw.Key)
    assert.deepEqual(symmetricKeyToBuffer(item.itemKey), symmetricKeyToBuffer(itemKey))
  })
}

test('camelCase API envelope is supported and password restrictions remain effective', async () => {
  const raw = await fixture()
  const item = await decryptCipher({ id: raw.Id, type: 1, key: raw.Key, name: raw.Name, login: { username: raw.Login.Username },
    edit: false, viewPassword: false }, owner)
  assert.equal(item.name, 'Synthetic Office Partner'); assert.equal(item.edit, false)
  assert.equal(item.viewPassword, false); assert.equal(item.decryptionFailed, false)
})

for (const [type, section, field, resultSection, resultField] of [
  [2, null, null, null, null], [3, 'Card', 'Number', 'card', 'number'],
  [4, 'Identity', 'Company', 'identity', 'company'], [5, 'SshKey', 'PrivateKey', 'sshKey', 'privateKey'],
]) {
  test(`per-item keys also decrypt cipher type ${type}`, async () => {
    const raw = { Type: type, Name: await encrypt('Synthetic type'), Notes: await encrypt('Synthetic note'),
      Key: await encryptSymmetricKey(itemKey, owner) }
    if (section) raw[section] = { [field]: await encrypt('Synthetic protected field') }
    const item = await decryptCipher(raw, owner)
    assert.equal(item.name, 'Synthetic type'); assert.equal(item.notes, 'Synthetic note')
    assert.equal(item.decryptionFailed, false)
    if (resultSection) assert.equal(item[resultSection][resultField], 'Synthetic protected field')
  })
}

test('attachment names and independent attachment keys are protected by the per-item key', async () => {
  const raw = await fixture()
  raw.Attachments = [{ Id: 'modern', FileName: await encrypt('Example.txt'), Key: await encryptSymmetricKey(attachmentKey, itemKey) },
    { Id: 'legacy', FileName: await encrypt('Legacy.txt') }]
  const item = await decryptCipher(raw, owner)
  assert.equal(item.decryptionFailed, false)
  const content = new TextEncoder().encode('Synthetic attachment')
  for (const [index, fileKey] of [[0, attachmentKey], [1, itemKey]]) {
    assert.equal(item.attachments[index].unavailable, false)
    const encrypted = await encryptFileData(content, fileKey)
    assert.deepEqual(new Uint8Array(await decryptFileData(encrypted, item.attachments[index].key)), content)
  }
  assert.equal(item.attachments[0].fileName, 'Example.txt')
})

for (const kind of ['wrong-owner', 'wrong-length', 'malformed']) {
  test(`a ${kind} envelope fails closed even if fields could be decrypted with the owner key`, async () => {
    const envelope = kind === 'wrong-owner' ? await encryptSymmetricKey(itemKey, destination)
      : kind === 'wrong-length' ? await encryptBuffer(new Uint8Array(32), owner.encKey, owner.macKey) : 'invalid-envelope'
    const item = await decryptCipher({ Id: 'synthetic-bad-key', Type: 1, Key: envelope,
      Name: await encrypt('Must not fall back', owner), Login: {}, Edit: true, ViewPassword: true,
      Attachments: [{ Id: 'legacy', FileName: await encrypt('Must not become available', owner) }] }, owner)
    assert.equal(item.name, ''); assert.equal(item.decryptionFailed, true)
    assert.equal(item.edit, false); assert.equal(item.viewPassword, false)
    assert.equal(item.attachments[0].unavailable, true)
    assert.equal(cipherEncryptionKey(item, owner), null)
    await assert.rejects(cipherKeyForSave(item, owner))
  })
}

test('ordinary edits retain the exact original key envelope', async () => {
  const item = await decryptCipher(await fixture(), owner)
  const context = await cipherKeyForSave(item, owner)
  assert.equal(context.encryptedKey, item.encryptedItemKey)
  assert.deepEqual(symmetricKeyToBuffer(context.key), symmetricKeyToBuffer(itemKey))
})

test('ownership change rewraps the existing item key only for its destination', async () => {
  const item = await decryptCipher(await fixture(), owner)
  const context = await cipherKeyForSave(item, destination, true)
  assert.notEqual(context.encryptedKey, item.encryptedItemKey)
  assert.deepEqual(symmetricKeyToBuffer(await decryptSymmetricKey(context.encryptedKey, destination)), symmetricKeyToBuffer(itemKey))
  await assert.rejects(decryptSymmetricKey(context.encryptedKey, owner))
  assert.equal(await decryptEncString(await encrypt('Existing content'), context.key.encKey, context.key.macKey), 'Existing content')
})

test('missing owner or item key cannot authorize a save from retained in-memory material', async () => {
  const item = await decryptCipher(await fixture(), owner)
  assert.equal(cipherEncryptionKey(item, null), null)
  assert.equal(cipherEncryptionKey({ ...item, itemKey: null }, owner), null)
  await assert.rejects(cipherKeyForSave({ ...item, itemKey: null }, owner))
  const legacy = await cipherKeyForSave({}, owner)
  assert.equal(legacy.key, owner); assert.equal(legacy.encryptedKey, null)
})
