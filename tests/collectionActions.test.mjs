import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import * as Vue from 'vue'
import { renderToString } from 'vue/server-renderer'
import { babelParse, parse } from 'vue/compiler-sfc'
import { compile } from '@vue/compiler-dom'

const app = parse(await readFile(new URL('../src/App.vue', import.meta.url), 'utf8')).descriptor
const list = parse(await readFile(new URL('../src/components/VaultList.vue', import.meta.url), 'utf8')).descriptor
function actualFunction(script, name, dependencies) {
  const node = babelParse(script, { sourceType: 'module' }).program.body.find(node => node.type === 'FunctionDeclaration' && node.id.name === name)
  return Function(...Object.keys(dependencies), `${script.slice(node.start, node.end)}; return ${name}`)(...Object.values(dependencies))
}
const decorate = actualFunction(app.scriptSetup.content, 'decorateCollection', { organizationForId: () => ({ type: 2, permissions: {} }) })
const canCreateSubfolder = actualFunction(list.scriptSetup.content, 'canCreateSubfolder', { canCreateCollectionInOrg: () => false })
const actions = list.template.content.match(/<div\s+v-if="\s*advancedMode\s*&&\s*\(\s*collection\.canManage[\s\S]*?<\/div>/u)[0]
const render = Function('Vue', compile(actions, { mode: 'function', prefixIdentifiers: true }).code)(Vue)

async function html(collection) {
  return renderToString(Vue.createSSRApp({
    components: Object.fromEntries(['PlusIcon', 'PencilOutlineIcon', 'DeleteOutlineIcon'].map(name => [name, { render: () => Vue.h('svg') }])),
    setup: () => ({ collection: decorate(collection), advancedMode: true, canCreateSubfolder,
      t: (_, text, params = {}) => text.replace('{name}', params.name ?? '') }), render,
  }))
}

test('ordinary user gets create, rename and empty-delete controls only for explicit folder capability', async () => {
  const collection = { id: 'synthetic', organizationId: 'org', path: 'Area/Folder', manage: false, manageFolders: true }
  const row = decorate(collection)
  assert.equal(row.canManage, true); assert.equal(row.canDelete, true); assert.equal(row.canDeleteNative, false)
  const result = await html(collection)
  assert.match(result, /Create subfolder/); assert.match(result, /Rename shared folder/); assert.match(result, /Delete shared folder/)
})

test('unsupported server and read-only or outside areas never expose privileged fallback actions', async () => {
  for (const collection of [{}, { readOnly: true }, { manageFolders: false }]) {
    assert.doesNotMatch(await html({ ...collection, path: 'Area' }), /<button/u)
  }
  assert.equal(canCreateSubfolder({ isVirtual: true, manageFolders: true }), false)
})
