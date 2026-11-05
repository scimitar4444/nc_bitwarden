import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import * as Vue from 'vue'
import { compile, parse as parseTemplate } from '@vue/compiler-dom'
import { parse } from '@vue/compiler-sfc'
import { renderToString } from '@vue/server-renderer'
import { PERSONAL_VAULT_ONLY, isPersonalItem, personalSync, scopedRequestOptions } from '../src/utils/vaultScope.js'

test('normal build retains full scope and request options', () => {
  assert.equal(PERSONAL_VAULT_ONLY, false)
  const options = { timeout: 30000, headers: { 'OCS-APIRequest': 'true' } }
  assert.equal(scopedRequestOptions(options), options)
  assert.deepEqual(scopedRequestOptions(options, true), { ...options, headers: { ...options.headers, 'X-Warden-Vault-Scope': 'personal' } })
  assert.deepEqual(options.headers, { 'OCS-APIRequest': 'true' })
})

test('the new personal mode requires its own build flag; existing native builds remain broad', () => {
  const source = readFileSync(new URL('../src/utils/vaultScope.js', import.meta.url), 'utf8')
    .split('\nexport function isPersonalItem')[0].replace('export const', 'const').replaceAll('import.meta.env', 'env')
  const enabled = env => Function('env', `${source};return PERSONAL_VAULT_ONLY;`)(env)
  assert.equal(enabled({}), false)
  assert.equal(enabled({ VITE_WARDEN_ZENTRAL_UNLOCK_PROTOTYPE: 'true' }), false)
  assert.equal(enabled({ VITE_WARDEN_ZENTRAL_PERSONAL_VAULT: 'true' }), false)
  assert.equal(enabled({ VITE_WARDEN_ZENTRAL_UNLOCK_PROTOTYPE: 'true', VITE_WARDEN_ZENTRAL_PERSONAL_VAULT: 'true' }), true)
})

test('personal pre-decryption projection excludes org keys, collections and all ambiguous ciphers', () => {
  const own = { Id: 'own', OrganizationId: null }
  const sync = { Profile: { Id: 'me', PrivateKey: 'own-rsa', Organizations: [{ Key: 'org-key' }] },
    Ciphers: [own, { Id: 'org', OrganizationId: 'org' }, { Id: 'unknown' }, { OrganizationId: false }],
    Collections: [{ Id: 'collection' }], Folders: [{ Id: 'folder' }] }
  const projected = personalSync(sync)
  assert.deepEqual(projected.Ciphers, [own])
  assert.deepEqual(projected.Collections, [])
  assert.deepEqual(projected.Profile.Organizations, [])
  assert.equal(projected.Profile.PrivateKey, 'own-rsa')
  assert.equal(sync.Ciphers.length, 4)
  assert.equal(sync.Profile.Organizations.length, 1)
  assert.equal(isPersonalItem({ organizationId: '', OrganizationId: 'org' }), false)
  assert.equal(isPersonalItem({ organizationId: null, collectionIds: ['orphan-org-collection'] }), false)
})

const descriptor = name => parse(readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8')).descriptor
function findNode(source, predicate) {
  let result
  function walk(node) {
    if (!result && node.type === 1 && predicate(node)) result = node
    for (const child of node.children ?? []) walk(child)
  }
  walk(parseTemplate(source))
  assert.ok(result)
  return result
}
const list = descriptor('components/VaultList.vue')
const collectionSection = findNode(list.template.content, node => node.props.some(prop => prop.name === 'if' && prop.exp?.content === '!personalOnly')
  && node.props.some(prop => prop.value?.content === 'bw-vault__folders'))
async function renderNode(source, personalOnly) {
  const render = Function('Vue', compile(source, { mode: 'function', prefixIdentifiers: true }).code)(Vue)
  const icon = { render: () => Vue.h('svg') }
  const components = Object.fromEntries(['ChevronRightIcon', 'ChevronDownIcon', 'PlusIcon', 'FilterOutlineIcon',
    'CloseIcon', 'FolderOutlineIcon', 'ArchiveOutlineIcon', 'PencilOutlineIcon', 'DeleteOutlineIcon'].map(name => [name, icon]))
  return renderToString(Vue.h({ render, components, setup: () => ({ personalOnly, passwordRestricted: false, hasNestedCollections: false,
    advancedMode: true, canCreateCollection: true, allCollectionRows: [], collectionRows: [], collectionSearch: '',
    t: (_, text) => text, form: { organizationId: '', default_target_mode: 'personal' }, organizationOptions: [] }),
  }))
}

test('native navigation omits collections and organization assignments; browser controls remain', async () => {
  assert.doesNotMatch(await renderNode(collectionSection.loc.source, true), /Collections|Create new collection/)
  assert.match(await renderNode(collectionSection.loc.source, false), /Collections/)
  const form = descriptor('components/ItemForm.vue')
  const select = findNode(form.template.content, node => node.props.some(prop => prop.name === 'if' && prop.exp?.content === '!personalOnly')
    && node.loc.source.includes('bw-item-organization'))
  assert.doesNotMatch(await renderNode(select.loc.source, true), /bw-item-organization/)
  assert.match(await renderNode(select.loc.source, false), /bw-item-organization/)
})

test('native defaults ignore stored organization destinations without rewriting browser preferences', () => {
  const script = descriptor('App.vue').scriptSetup.content
  const start = script.indexOf('const defaultTarget = computed(')
  const source = script.slice(start, script.indexOf('\nconst SELECTED_ITEM_STORAGE_KEY', start))
  const context = Vue.ref({ kind: 'collection', organizationId: 'org', collectionId: 'collection' })
  const preference = Vue.ref({ organizationId: 'org', collectionId: 'collection' })
  const target = Function('computed', 'personalOnly', 'activeCreateContext', 'preferenceDefaultTarget',
    `${source};return defaultTarget;`)(Vue.computed, true, context, preference)
  assert.deepEqual(target.value, { organizationId: '', collectionId: '' })
  assert.equal(context.value.organizationId, 'org')
  assert.equal(preference.value.organizationId, 'org')
})

test('native navigation selection has its own storage keys and keeps browser state intact', () => {
  const script = list.scriptSetup.content
  const start = script.indexOf('const NAVIGATION_STATE_STORAGE_KEY =')
  const code = script.slice(start, script.indexOf('\nfunction readStoredNavigationSections()', start))
  const keys = personalOnly => Function('props', `${code};return [NAVIGATION_STATE_STORAGE_KEY,NAVIGATION_SELECTION_STORAGE_KEY];`)({ personalOnly })
  assert.deepEqual(keys(false), ['nc_bitwarden.navigation_sections.v1', 'nc_bitwarden.navigation_selection.v1'])
  assert.deepEqual(keys(true), keys(false).map(key => key + '.personal'))
})

test('personal folder moves remain usable while collection transfer is blocked', async () => {
  const script = descriptor('App.vue').scriptSetup.content
  const start = script.indexOf('async function moveItemsToFolder(')
  const code = script.slice(start, script.indexOf('\nfunction clearDropTransfer()', start))
  const writes = []
  const move = Function('personalOnly', 'itemsForIds', 'canEditCipherItem', 'normalizeId', 'VaultwardenApi',
    'resetBulkSelection', 'reloadVaultAndReset', `${code};return moveItemsToFolder;`)(
    true, () => [{ id: 'own', organizationId: null }], () => true, value => value || null,
    { updateCipherPartial: async (...args) => writes.push(args) }, () => {}, async () => {},
  )
  await move({ itemIds: ['own'], folderId: 'folder' })
  assert.deepEqual(writes, [['own', { folderId: 'folder', favorite: false }]])
  const transferStart = script.indexOf('async function addItemsToCollection(')
  const transfer = script.slice(transferStart, script.indexOf('\nasync function runBulkCipherOperation(', transferStart))
  const noTransfer = Function('personalOnly', 'itemsForIds', `${transfer};return addItemsToCollection;`)(
    true, () => { throw Error('Must not start a transfer or read organization data') })
  await noTransfer({ itemIds: ['own'], collection: { id: 'collection' } })
})
