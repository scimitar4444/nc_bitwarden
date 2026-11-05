import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import * as Vue from 'vue'
import { compile } from '@vue/compiler-dom'
import { parse } from '@vue/compiler-sfc'
import { renderToString } from '@vue/server-renderer'
import { normalizeVaultSearch } from '../src/utils/vaultSearch.js'

const descriptor = parse(readFileSync(new URL('../src/components/VaultList.vue', import.meta.url), 'utf8')).descriptor
const template = descriptor.template.content.match(/<Teleport[\s\S]*?<\/Teleport>/u)[0]
const render = Function('Vue', compile(template, { mode: 'function', prefixIdentifiers: true }).code)(Vue)

async function renderSearch({ target = '', query = 'Example', scope = 'both', blocked = false, personalOnly = false } = {}) {
  const context = {}
  const icon = { render: () => Vue.h('svg') }
  const component = {
    components: { MagnifyIcon: icon, CloseIcon: icon, AccountOutlineIcon: icon, DomainIcon: icon, ChevronRightIcon: icon },
    setup: () => ({ personalOnly, searchTarget: target, search: query, searchScope: scope,
      normalizedSearchTerm: normalizeVaultSearch(query), searchResultsDisabled: blocked,
      filtered: [{ id: 'synthetic' }], showSearchResults() {},
      t: (_, text, parameters = {}) => text.replace('{count}', parameters.count),
    }),
    render,
  }
  const html = await renderToString(Vue.h(component, null, {
    searchActions: () => Vue.h('button', { 'aria-label': 'Refresh synthetic preview' }),
  }), context)
  return { html, teleported: context.teleports?.[target] ?? '' }
}

test('desktop retains the existing search input in its navigation without mobile actions', async () => {
  const { html, teleported } = await renderSearch()
  assert.match(html, /id="bw-vault-global-search"/u)
  assert.match(html, /value="Example"/u)
  assert.equal(teleported, '')
  assert.doesNotMatch(html, /Refresh synthetic preview/u)
})

test('phone renders exactly one current search in the persistent target, including its scope and refresh action', async () => {
  const { html, teleported } = await renderSearch({ target: '#bw-vault-mobile-search', query: 'Same query', scope: 'organization' })
  assert.doesNotMatch(html, /<input/u)
  assert.equal((teleported.match(/id="bw-vault-global-search"/gu) ?? []).length, 1)
  assert.match(teleported, /value="Same query"/u)
  assert.match(teleported, /aria-label="Organization" aria-pressed="true"/u)
  assert.match(teleported, /Refresh synthetic preview/u)
  assert.match(teleported, /aria-label="Show results: 1"/u)
})

test('an open edit disables result navigation and explains how to continue; empty search has no result action', async () => {
  const blocked = await renderSearch({ target: '#bw-vault-mobile-search', blocked: true })
  assert.match(blocked.teleported, /aria-label="Show results: 1" disabled/u)
  assert.match(blocked.teleported, /Finish editing before showing search results/u)
  const empty = await renderSearch({ target: '#bw-vault-mobile-search', query: '  ' })
  assert.doesNotMatch(empty.teleported, /aria-label="Show results:/u)
})

test('the actual result handler never navigates for an empty query or open edit and does not reset the query/scope', () => {
  const script = descriptor.scriptSetup.content
  const code = script.slice(script.indexOf('function showSearchResults()'), script.indexOf('\nfunction searchScopeMatches('))
  for (const [query, blocked, expected] of [['', false, 0], ['   ', false, 0], ['Example', true, 0], ['Example', false, 1]]) {
    const normalized = Vue.ref(normalizeVaultSearch(query)); const props = { searchResultsDisabled: blocked }; const events = []
    const handler = Function('normalizedSearchTerm', 'props', 'emit', `${code};return showSearchResults;`)(normalized, props, event => events.push(event))
    handler()
    assert.equal(events.length, expected)
    assert.equal(normalized.value, normalizeVaultSearch(query))
    if (expected) assert.equal(events[0], 'show-search-results')
  }
})


test('native search keeps the global query and result action but offers no organization scope', async () => {
  const result = await renderSearch({ personalOnly: true, target: '#bw-vault-mobile-search' })
  assert.match(result.teleported, /Personal vault/)
  assert.match(result.teleported, /Search personal vault/)
  assert.match(result.teleported, /Show results: 1/)
  assert.doesNotMatch(result.teleported, /scope-switch|aria-label="Organization"|Personal and organization vaults/)
})
