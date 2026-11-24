import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import * as vue from 'vue'
import { renderToString } from 'vue/server-renderer'
import { babelParse, compileScript, parse } from 'vue/compiler-sfc'
import * as crypto from '../src/services/crypto.js'

const url = new URL('../src/components/AttachmentManager.vue', import.meta.url)
const descriptor = parse(await readFile(url, 'utf8')).descriptor
const compiled = compileScript(descriptor, { id: 'attachment-key-regression', genDefaultAs: 'ManagerUnderTest' })
const imports = babelParse(compiled.content, { sourceType: 'module' }).program.body.filter(node => node.type === 'ImportDeclaration')
let source = compiled.content
for (const node of [...imports].reverse()) source = source.slice(0, node.start) + source.slice(node.end)

async function manager(props) {
  const requests = [], bindings = {}
  for (const declaration of imports) {
    const name = declaration.source.value
    const module = name === 'vue' ? vue : name.endsWith('/crypto.js') ? crypto
      : name.endsWith('/attachments.js') ? { uploadCipherAttachment: async (...args) => {
        requests.push(args); return { id: 'synthetic-attachment', fileName: 'Example.txt' }
      }, downloadCipherAttachment: async () => {} }
        : name.endsWith('/attachmentLimit.js') ? { DEFAULT_ATTACHMENT_MAX_MB: 50, loadAttachmentLimit: async () => ({ maxMb: 50 }) }
          : name.endsWith('/api.js') ? { VaultwardenApi: {} } : { default: {} }
    for (const specifier of declaration.specifiers) bindings[specifier.local.name] = module[specifier.type === 'ImportDefaultSpecifier' ? 'default' : specifier.imported.name]
  }
  const component = Function(...Object.keys(bindings), `${source}; return ManagerUnderTest`)(...Object.values(bindings))
  let model
  await renderToString(vue.createSSRApp({ ...component, setup(p, context) { model = component.setup(p, context); return () => null } }, props))
  return { model, requests }
}

for (const organizationId of [null, 'synthetic-org']) {
  test(`attachment upload for a keyed ${organizationId ? 'shared' : 'personal'} item receives the item encryption key`, async () => {
    const ownerKey = crypto.generateUserSymmetricKey(), itemKey = crypto.generateUserSymmetricKey()
    const f = await manager({ item: { id: 'synthetic-item', organizationId, itemKey,
      encryptedItemKey: await crypto.encryptSymmetricKey(itemKey, ownerKey) }, userKey: ownerKey,
    organizationKeys: { 'synthetic-org': ownerKey } })
    await f.model.uploadSelectedFile({ target: { value: 'file', files: [{ name: 'Example.txt', size: 1 }] } })
    assert.equal(f.requests.length, 1)
    assert.deepEqual(crypto.symmetricKeyToBuffer(f.requests[0][2]), crypto.symmetricKeyToBuffer(itemKey))
    assert.notDeepEqual(crypto.symmetricKeyToBuffer(f.requests[0][2]), crypto.symmetricKeyToBuffer(ownerKey))
  })
}

test('missing item key or read-only item prevents attachment upload', async () => {
  const ownerKey = crypto.generateUserSymmetricKey()
  for (const props of [{ encryptedItemKey: 'invalid', itemKey: null }, { encryptedItemKey: null, readOnly: true }]) {
    const f = await manager({ item: { id: 'synthetic-item', ...props }, userKey: ownerKey, readOnly: Boolean(props.readOnly) })
    await f.model.uploadSelectedFile({ target: { value: 'file', files: [{ name: 'Example.txt', size: 1 }] } })
    assert.equal(f.requests.length, 0)
  }
})
