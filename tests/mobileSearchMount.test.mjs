import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import * as Vue from 'vue'
import { compile } from '@vue/compiler-dom'
import { parse } from '@vue/compiler-sfc'

const template = parse(readFileSync(new URL('../src/components/VaultList.vue', import.meta.url), 'utf8'))
  .descriptor.template.content.match(/<Teleport[\s\S]*?<\/Teleport>/gu).join('\n')
const render = Function('Vue', compile(template, { mode: 'function', prefixIdentifiers: true }).code)(Vue)

// querySelector only sees the connected tree, just like document.querySelector.
// During login, the target and VaultList mount inside a still-detached parent.
function fixture() {
  function node(tag, text = '') {
    return { tag, tagName: tag.toUpperCase(), text, children: [], parent: null, props: {}, value: '',
      addEventListener() {}, removeEventListener() {} }
  }
  const root = node('root')
  function descendants(parent) {
    return [parent, ...parent.children.flatMap(descendants)]
  }
  const find = predicate => descendants(root).find(predicate)
  const renderer = Vue.createRenderer({
    createElement: tag => node(tag), createText: text => node('text', text),
    createComment: text => node('comment', text),
    setText: (el, text) => { el.text = text },
    setElementText: (el, text) => { el.text = text; el.children = [] },
    patchProp: (el, key, _, value) => { el.props[key] = value },
    parentNode: el => el.parent,
    nextSibling: el => el.parent?.children[el.parent.children.indexOf(el) + 1] ?? null,
    remove(el) { if (el.parent) el.parent.children.splice(el.parent.children.indexOf(el), 1); el.parent = null },
    insert(el, parent, anchor = null) {
      if (!parent) throw Error('Cannot insert a search into a missing target')
      if (el.parent) el.parent.children.splice(el.parent.children.indexOf(el), 1)
      const index = anchor ? parent.children.indexOf(anchor) : parent.children.length
      parent.children.splice(index, 0, el); el.parent = parent
    },
    querySelector: selector => find(el => '#' + el.props.id === selector) ?? null,
  })
  const loggedIn = Vue.ref(false); const pane = Vue.ref('navigation'); const errors = []
  const icon = { render: () => Vue.h('svg') }
  const Search = {
    components: { MagnifyIcon: icon, CloseIcon: icon, AccountOutlineIcon: icon, DomainIcon: icon, ChevronRightIcon: icon, ChevronDownIcon: icon },
    setup: () => ({ personalOnly: false, searchTarget: '#bw-vault-mobile-search', search: 'Example', searchScope: 'both',
      normalizedSearchTerm: 'example', searchResultsDisabled: false, filtered: [{ id: 'synthetic' }],
      activeCategory: { id: 'all', label: 'All items', icon }, visibleCategories: [], categoryMenu: Vue.ref(null),
      selectedCategory: 'all', selectedFolder: null, selectedCollection: null, categoryCount: () => 1,
      // Category actions have their own controller regression tests.
      toggleCategoryMenu() {}, closeCategoryMenu() {},
      showSearchResults() { pane.value = 'items' },
      t: (_, text, params = {}) => text.replace('{count}', params.count),
    }), render,
  }
  const App = { render: () => loggedIn.value
    ? Vue.h('section', [Vue.h('div', { id: 'bw-vault-mobile-search' }), Vue.h('aside', [Vue.h(Search)]),
      Vue.h('main', { 'data-pane': pane.value }, pane.value === 'items' ? 'Synthetic result' : '')])
    : Vue.h('p', 'Locked') }
  const app = renderer.createApp(App)
  app.config.errorHandler = error => errors.push(error)
  app.config.warnHandler = warning => errors.push(Error(warning))
  app.mount(root)
  return { app, root, loggedIn, pane, errors, find, descendants }
}

test('phone search mounts after asynchronous login into the newly inserted vault parent, and opens results', async () => {
  const f = fixture()
  assert.equal(f.find(el => el.tag === 'input'), undefined)
  f.loggedIn.value = true
  await Vue.nextTick()
  assert.deepEqual(f.errors, [])
  const target = f.find(el => el.props.id === 'bw-vault-mobile-search')
  const input = f.find(el => el.props.id === 'bw-vault-global-search')
  assert.ok(target && input)
  assert.ok(f.descendants(target).includes(input))
  const category = f.find(el => el.props.class === 'bw-category-select__current')
  assert.ok(category && f.descendants(target).includes(category))
  assert.equal(input.value, 'Example')
  f.find(el => el.props['aria-label'] === 'Show results: 1').props.onClick()
  await Vue.nextTick()
  assert.equal(f.find(el => el.tag === 'main').text, 'Synthetic result')
  f.app.unmount()
})

test('lock and a later login remove and rebuild exactly one search without stale detached targets', async () => {
  const f = fixture()
  for (let attempt = 0; attempt < 3; attempt++) {
    f.loggedIn.value = true
    await Vue.nextTick()
    assert.equal(f.descendants(f.root).filter(el => el.tag === 'input').length, 1)
    assert.deepEqual(f.errors, [])
    f.loggedIn.value = false
    await Vue.nextTick()
    assert.equal(f.find(el => el.tag === 'input'), undefined)
  }
  f.app.unmount()
})
