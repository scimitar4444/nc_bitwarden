import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import * as vue from 'vue'
import { renderToString } from 'vue/server-renderer'
import { babelParse, compileScript, parse } from 'vue/compiler-sfc'
import * as crypto from '../src/services/crypto.js'

const url = new URL('../src/components/CollectionDialog.vue', import.meta.url)
const descriptor = parse(await readFile(url, 'utf8')).descriptor
const compiled = compileScript(descriptor, { id: 'collection-create-context', genDefaultAs: 'DialogUnderTest' })
const imports = babelParse(compiled.content, { sourceType: 'module' }).program.body.filter(n => n.type === 'ImportDeclaration')
let source = compiled.content
for (const declaration of [...imports].reverse()) source = source.slice(0, declaration.start) + source.slice(declaration.end)
const keys = { 'org-a': crypto.generateUserSymmetricKey(), 'org-b': crypto.generateUserSymmetricKey() }

async function dialog(options = {}) {
  const requests = []; const saved = []
  const details = { groups: [{ id: 'synthetic-group', readOnly: false }], users: [{ id: 'synthetic-member', readOnly: true }], externalId: 'synthetic-external' }
  const api = {
    async createCollection(org, data) { requests.push({ method: 'create', org, data }); return { id: 'new', organizationId: org, ...data } },
    async updateCollection(org, id, data) { requests.push({ method: 'update', org, id, data }); return { id, organizationId: org, ...data } },
    async getCollectionDetails() { return details },
  }
  const bindings = {}
  for (const declaration of imports) {
    const name = declaration.source.value
    const mod = name === 'vue' ? vue : name === '@nextcloud/l10n' ? { t: (_, text) => text }
      : name === '../services/api.js' ? { VaultwardenApi: api }
        : name === '../services/crypto.js' ? crypto : { default: {} }
    for (const specifier of declaration.specifiers) bindings[specifier.local.name] = mod[specifier.type === 'ImportDefaultSpecifier' ? 'default' : specifier.imported.name]
  }
  const component = Function(...Object.keys(bindings), `${source};return DialogUnderTest`)(...Object.values(bindings))
  let model
  await renderToString(vue.createSSRApp({ ...component, setup(props, context) { model = component.setup(props, context); return () => null } }, {
    organizations: [{ id: 'org-a', name: 'A', canCreateCollections: true }, { id: 'org-b', name: 'B', canCreateCollections: true }],
    collections: [], organizationKeys: keys, onSaved: value => saved.push(value), ...options,
  }))
  return { model, requests, saved, details }
}

test('plus on a shared folder preselects its organization and parent and creates only the encrypted child', async () => {
  const f = await dialog({ parentCollection: { id: 'parent', organizationId: 'org-b', name: 'House/IT', path: 'House/IT' },
    collections: [{ id: 'parent', organizationId: 'org-b', name: 'House/IT' }] })
  assert.equal(f.model.organizationId.value, 'org-b')
  assert.equal(f.model.parentPath.value, 'House/IT')
  assert.deepEqual(f.requests, [])
  f.model.name.value = 'New folder'
  await f.model.save()
  assert.equal(f.requests.length, 1); assert.equal(f.requests[0].org, 'org-b')
  assert.equal(await crypto.decryptEncString(f.requests[0].data.name, keys['org-b'].encKey, keys['org-b'].macKey), 'House/IT/New folder')
  assert.deepEqual(f.requests[0].data.groups, []); assert.deepEqual(f.requests[0].data.users, [])
  assert.equal(f.saved[0].name, 'House/IT/New folder')
})

test('plus on a virtual intermediate folder offers that exact parent without creating another collection first', async () => {
  const f = await dialog({ parentCollection: { isVirtual: true, organizationId: 'org-b', path: 'House/IT' },
    collections: [{ id: 'leaf', organizationId: 'org-b', name: 'House/IT/Existing' }] })
  assert.equal(f.model.parentPath.value, 'House/IT')
  assert.ok(f.model.parentOptions.value.some(option => option.value === 'House/IT'))
  f.model.name.value = 'Another'; await f.model.save()
  assert.equal(f.requests.length, 1); assert.equal(f.requests[0].method, 'create')
  assert.equal(f.saved[0].name, 'House/IT/Another')
})

test('header plus creates at top level while rename keeps its loaded parent and access assignments', async () => {
  const root = await dialog(); assert.equal(root.model.parentPath.value, '')
  root.model.name.value = 'Root'; await root.model.save(); assert.equal(root.saved[0].name, 'Root')
  const f = await dialog({ collection: { id: 'existing', organizationId: 'org-a', name: 'Original/Existing' },
    parentCollection: { organizationId: 'org-b', path: 'Wrong parent' } })
  assert.equal(f.model.organizationId.value, 'org-a'); assert.equal(f.model.parentPath.value, 'Original')
  f.model.name.value = 'Renamed'; await f.model.save()
  assert.equal(f.requests.length, 1); assert.equal(f.requests[0].method, 'update')
  assert.deepEqual(f.requests[0].data.groups, f.details.groups)
  assert.deepEqual(f.requests[0].data.users, f.details.users)
  assert.equal(f.saved[0].name, 'Original/Renamed')
})
