import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import * as vue from 'vue'
import { renderToString } from 'vue/server-renderer'
import { babelParse, compileScript, parse } from 'vue/compiler-sfc'

import {
  decryptEncString,
  decryptSymmetricKey,
  encryptSymmetricKey,
  generateUserSymmetricKey,
  symmetricKeyToBuffer,
} from '../src/services/crypto.js'

const formUrl = new URL('../src/components/ItemForm.vue', import.meta.url)
const source = await readFile(formUrl, 'utf8')
const compiled = compileScript(parse(source).descriptor, {
  id: 'item-form-save-regression',
  genDefaultAs: 'ItemFormUnderTest',
})
const imports = babelParse(compiled.content, { sourceType: 'module' })
  .program.body.filter(node => node.type === 'ImportDeclaration')

// Exercise the real Vue setup, payload builder, save branches and cryptography.
// Only visual children, localization and outbound API calls are substituted.
let setupSource = compiled.content
for (const declaration of [...imports].reverse()) {
  setupSource = setupSource.slice(0, declaration.start)
    + setupSource.slice(declaration.end)
}

const accountId = '11111111-1111-4111-8111-111111111111'
const organizationId = '22222222-2222-4222-8222-222222222222'
const otherOrganizationId = '33333333-3333-4333-8333-333333333333'
const cipherId = '44444444-4444-4444-8444-444444444444'
const createdCipherId = '55555555-5555-4555-8555-555555555555'
const revisionDate = '2026-10-21T07:00:00.000Z'
const personalKey = generateUserSymmetricKey()
const organizationKey = generateUserSymmetricKey()
const otherOrganizationKey = generateUserSymmetricKey()

function existingItem(owner = null) {
  return {
    id: cipherId,
    type: 1,
    name: 'Existing entry',
    notes: 'Existing note',
    revisionDate,
    organizationId: owner,
    collectionIds: owner ? [`collection-${owner}`] : [],
    login: {
      username: 'test-user',
      password: 'test-password',
      uris: [],
    },
  }
}

async function itemForm(options = {}) {
  const requests = []
  const saved = []
  const attachmentCopies = []
  const props = {
    userKey: personalKey,
    vaultUserId: accountId,
    organizationKeys: {
      [organizationId]: organizationKey,
      [otherOrganizationId]: otherOrganizationKey,
    },
    collections: [organizationId, otherOrganizationId].map(id => ({
      id: `collection-${id}`,
      organizationId: id,
      name: 'Collection',
      readOnly: false,
    })),
    advancedMode: true,
    onSaved: value => saved.push(value),
    ...options,
  }
  const api = Object.fromEntries([
    'updateCipher', 'createCipher', 'createOrganizationCipher',
    'shareCipher', 'deleteCipher', 'updateCipherCollections',
  ].map(method => [method, async (...args) => {
    requests.push({ method, args })
    const body = args.at(-1)
    const payload = body?.cipher ?? body
    return {
      ...payload,
      id: ['updateCipher', 'shareCipher'].includes(method) ? args[0] : createdCipherId,
      revisionDate,
      collectionIds: body?.collectionIds ?? [],
    }
  }]))

  const bindings = {}
  for (const declaration of imports) {
    const moduleName = declaration.source.value
    let module
    if (moduleName === 'vue') {
      module = vue
    } else if (moduleName === '@nextcloud/l10n') {
      module = { t: (_app, text) => text }
    } else if (moduleName === '../services/api.js') {
      module = { VaultwardenApi: api }
    } else if (moduleName === '../services/attachments.js') {
      module = { copyCipherAttachments: async (...args) => { attachmentCopies.push(args) } }
    } else if (moduleName.endsWith('.vue') || moduleName.startsWith('@nextcloud/vue/')) {
      module = { default: {} }
    } else {
      module = await import(new URL(moduleName, formUrl))
    }
    for (const specifier of declaration.specifiers) {
      const imported = specifier.type === 'ImportDefaultSpecifier'
        ? 'default'
        : specifier.imported.name
      bindings[specifier.local.name] = module[imported]
    }
  }

  const component = new Function(
    ...Object.keys(bindings),
    `${setupSource}\nreturn ItemFormUnderTest`,
  )(...Object.values(bindings))
  let model
  await renderToString(vue.createSSRApp({
    ...component,
    setup(componentProps, context) {
      model = component.setup(componentProps, context)
      return () => null
    },
  }, props))
  return { model, requests, saved, attachmentCopies }
}

async function plaintext(encrypted, key) {
  return decryptEncString(encrypted, key.encKey, key.macKey)
}

for (const owner of [null, organizationId]) {
  test(`editing ${owner ? 'an organization' : 'a personal'} item sends the loaded vault user ID`, async () => {
    const { model, requests, saved } = await itemForm({ item: existingItem(owner) })
    await model.save()

    assert.equal(model.error.value, '')
    assert.equal(requests.length, 1)
    assert.equal(requests[0].method, 'updateCipher')
    const payload = requests[0].args[1]
    assert.equal(payload.encryptedFor, accountId)
    assert.equal(payload.organizationId, owner)
    assert.equal(payload.lastKnownRevisionDate, revisionDate)
    const key = owner ? organizationKey : personalKey
    assert.equal(await plaintext(payload.name, key), 'Existing entry')
    assert.equal(await plaintext(payload.login.password, key), 'test-password')
    assert.equal(saved[0].item.name, 'Existing entry')
    assert.equal(saved[0].item.login.password, 'test-password')
  })

  test(`creating ${owner ? 'an organization' : 'a personal'} item includes encryptedFor`, async () => {
    const { model, requests } = await itemForm({
      defaultOrganizationId: owner ?? '',
      defaultCollectionId: owner ? `collection-${owner}` : '',
    })
    model.form.name = 'New entry'
    model.form.password = 'new-password'
    await model.save()

    assert.equal(model.error.value, '')
    assert.equal(requests.length, 1)
    assert.equal(requests[0].method, owner ? 'createOrganizationCipher' : 'createCipher')
    const requestBody = requests[0].args[0]
    const payload = requestBody.cipher ?? requestBody
    assert.equal(payload.encryptedFor, accountId)
    assert.equal(payload.organizationId, owner)
    assert.equal(await plaintext(payload.name, owner ? organizationKey : personalKey), 'New entry')
  })
}

test('inline note saves carry the same vault account context', async () => {
  const { model, requests } = await itemForm({
    item: existingItem(organizationId),
    headless: true,
    autoSave: true,
  })
  model.form.notes = 'Changed inline note'
  await model.save()

  assert.equal(model.error.value, '')
  assert.equal(requests[0].method, 'updateCipher')
  const payload = requests[0].args[1]
  assert.equal(payload.encryptedFor, accountId)
  assert.equal(await plaintext(payload.notes, organizationKey), 'Changed inline note')
})

test('sharing a personal item retains the user ID and encrypts for the organization', async () => {
  const { model, requests } = await itemForm({
    item: existingItem(),
    transferOrganizationId: organizationId,
    transferCollectionId: `collection-${organizationId}`,
  })
  await model.save()

  assert.equal(model.error.value, '')
  assert.equal(requests[0].method, 'shareCipher')
  const payload = requests[0].args[1].cipher
  assert.equal(payload.encryptedFor, accountId)
  assert.equal(payload.organizationId, organizationId)
  assert.equal(await plaintext(payload.login.password, organizationKey), 'test-password')
  await assert.rejects(plaintext(payload.login.password, personalKey))
})

for (const target of [null, otherOrganizationId]) {
  test(`moving an organization item to ${target ? 'another organization' : 'the personal vault'} keeps encryptedFor`, async () => {
    const { model, requests } = await itemForm({ item: existingItem(organizationId) })
    model.form.organizationId = target ?? ''
    model.form.collectionIds = target ? [`collection-${target}`] : []
    await model.save()

    assert.equal(model.error.value, '')
    assert.deepEqual(requests.map(request => request.method), ['createOrganizationCipher', 'deleteCipher'])
    const payload = requests[0].args[0].cipher
    assert.equal(payload.encryptedFor, accountId)
    assert.equal(payload.organizationId, target)
    assert.equal(await plaintext(payload.login.password, target ? otherOrganizationKey : personalKey), 'test-password')
    await assert.rejects(plaintext(payload.login.password, organizationKey))
  })
}

async function keyedItem(owner = null) {
  const itemKey = generateUserSymmetricKey()
  return { ...existingItem(owner), itemKey,
    encryptedItemKey: await encryptSymmetricKey(itemKey, owner ? organizationKey : personalKey) }
}

for (const owner of [null, organizationId]) {
  test(`editing a keyed ${owner ? 'shared' : 'personal'} item keeps its envelope and readable content`, async () => {
    const item = await keyedItem(owner)
    const f = await itemForm({ item })
    f.model.form.password = 'Changed synthetic password'
    await f.model.save()
    assert.equal(f.model.error.value, ''); assert.equal(f.requests.length, 1)
    const payload = f.requests[0].args[1]
    assert.equal(payload.key, item.encryptedItemKey)
    assert.equal(await plaintext(payload.name, item.itemKey), item.name)
    assert.equal(await plaintext(payload.login.password, item.itemKey), 'Changed synthetic password')
    assert.equal(f.saved[0].item.login.password, 'Changed synthetic password')
    assert.equal(f.saved[0].item.decryptionFailed, false)
    assert.equal(f.saved[0].item.encryptedItemKey, item.encryptedItemKey)
  })
}

for (const [sourceOwner, targetOwner] of [[null, organizationId], [organizationId, null], [organizationId, otherOrganizationId]]) {
  test(`keyed ownership transfer ${sourceOwner ?? 'personal'} to ${targetOwner ?? 'personal'} rewraps for the correct destination`, async () => {
    const item = await keyedItem(sourceOwner)
    const f = await itemForm({ item })
    f.model.form.organizationId = targetOwner ?? ''
    f.model.form.collectionIds = targetOwner ? [`collection-${targetOwner}`] : []
    await f.model.save()
    assert.equal(f.model.error.value, '')
    const request = f.requests[0]
    const payload = request.method === 'shareCipher' ? request.args[1].cipher : request.args[0].cipher
    const destinationKey = targetOwner === otherOrganizationId ? otherOrganizationKey : targetOwner ? organizationKey : personalKey
    const oldOwnerKey = sourceOwner ? organizationKey : personalKey
    assert.deepEqual(symmetricKeyToBuffer(await decryptSymmetricKey(payload.key, destinationKey)), symmetricKeyToBuffer(item.itemKey))
    await assert.rejects(decryptSymmetricKey(payload.key, oldOwnerKey))
    assert.equal(await plaintext(payload.login.password, item.itemKey), 'test-password')
    assert.equal(f.saved[0].item.decryptionFailed, false)
    assert.equal(f.saved[0].item.name, item.name)
  })
}

test('attachment transfer uses the item key for filenames and key wrapping at its destination', async () => {
  const item = await keyedItem(organizationId)
  item.attachments = [{ id: 'synthetic-attachment', fileName: 'Example.txt', key: generateUserSymmetricKey() }]
  const f = await itemForm({ item })
  f.model.form.organizationId = otherOrganizationId
  f.model.form.collectionIds = [`collection-${otherOrganizationId}`]
  await f.model.save()
  assert.equal(f.model.error.value, '')
  assert.equal(f.attachmentCopies.length, 1)
  assert.deepEqual(symmetricKeyToBuffer(f.attachmentCopies[0][2]), symmetricKeyToBuffer(item.itemKey))
  assert.deepEqual(f.requests.map(request => request.method), ['createOrganizationCipher', 'deleteCipher'])
})

test('a missing unwrapped item key blocks writes and retains the draft', async () => {
  const item = await keyedItem(organizationId); item.itemKey = null
  const f = await itemForm({ item })
  f.model.form.name = 'Draft must survive'
  await f.model.save()
  assert.equal(f.requests.length, 0)
  assert.equal(f.model.form.name, 'Draft must survive')
})

test('missing profile identity prevents sending a save request and retains the edits', async t => {
  t.mock.method(console, 'error', () => {})
  const { model, requests, saved } = await itemForm({
    item: existingItem(),
    vaultUserId: '',
  })
  model.form.notes = 'Unsaved changes'
  await model.save()

  assert.equal(requests.length, 0)
  assert.equal(saved.length, 0)
  assert.match(model.error.value, /vault account could not be identified/u)
  assert.equal(model.form.notes, 'Unsaved changes')
  assert.equal(model.saving.value, false)
})
