import assert from 'node:assert/strict'
import test from 'node:test'
import { createPhoneNavigation } from '../src/utils/phoneNavigation.js'

function fixture() {
  const url = 'https://nextcloud.mission-leben.de/apps/nc_bitwarden/'
  const entries = [{ unrelated: 'preserved' }]; const events = []; let cursor = 0
  let frame = { pane: 'items', itemId: null, overlay: '' }; let denied = false; let notices = 0; let nextKey = 0
  const listeners = new Set(); const applied = []
  const view = { location: { href: url },
    addEventListener: (_, cb) => listeners.add(cb), removeEventListener: (_, cb) => listeners.delete(cb),
    history: { get state() { return entries[cursor] },
      replaceState(state, _, target) { assert.equal(target, url); entries[cursor] = structuredClone(state) },
      pushState(state, _, target) { assert.equal(target, url); entries.splice(cursor + 1); entries.push(structuredClone(state)); cursor++ },
      go(delta) { events.push(() => { const target = cursor + delta; if (target < 0 || target >= entries.length) return
        cursor = target; for (const cb of listeners) cb({ state: entries[cursor] }) }) },
    } }
  const nav = createPhoneNavigation({ view, read: () => frame, apply: value => { frame = { ...value }; applied.push(frame) },
    blocked: () => denied, onBlocked: () => notices++, newKey: () => 'document-' + ++nextKey })
  const flush = () => { let n = 0; while (events.length) { assert.ok(++n < 30); events.shift()() } }
  return { nav, view, entries, applied, flush, tick: () => events.shift()?.(), get frame() { return frame },
    set frame(value) { frame = value; nav.visit(value) }, set denied(value) { denied = value },
    get notices() { return notices }, pop(state) { for (const cb of listeners) cb({ state }) } }
}

test('phone Back returns from a related entry to the prior entry, then the filtered list, with no URL or account data in history', () => {
  const f = fixture(); f.nav.start()
  f.frame = { pane: 'main', itemId: 'synthetic-a', overlay: '' }
  f.frame = { pane: 'main', itemId: 'synthetic-b', overlay: '' }
  f.nav.back(); f.flush(); assert.equal(f.frame.itemId, 'synthetic-a')
  f.view.history.go(-1); f.flush(); assert.equal(f.frame.pane, 'items')
  for (const state of f.entries) {
    assert.equal(state.unrelated, 'preserved')
    assert.deepEqual(Object.keys(state.__wardenPhoneNavigation).sort(), ['index', 'key'])
    assert.doesNotMatch(JSON.stringify(state), /synthetic|password|token|search|category/)
  }
})

test('opening folders and selecting a category return to the existing list root instead of exiting the app', () => {
  const f = fixture(); f.nav.start()
  f.frame = { pane: 'navigation', itemId: null, overlay: '' }
  f.frame = { pane: 'items', itemId: null, overlay: '' }
  f.flush(); assert.equal(f.frame.pane, 'items')
  assert.equal(f.view.history.state.__wardenPhoneNavigation.index, 0)
})

test('a restored detail seeds a list underneath it', () => {
  const f = fixture(); f.frame = { pane: 'main', itemId: 'synthetic-existing', overlay: '' }; f.nav.start()
  f.nav.back(); f.flush(); assert.equal(f.frame.pane, 'items')
})

test('native Back repairs its history movement while a draft/dialog is open without discarding it', () => {
  const f = fixture(); f.nav.start()
  f.frame = { pane: 'main', itemId: null, overlay: 'edit' }; f.denied = true
  f.view.history.go(-1); f.flush()
  assert.equal(f.frame.overlay, 'edit'); assert.equal(f.applied.length, 0); assert.equal(f.notices, 1)
  assert.equal(f.view.history.state.__wardenPhoneNavigation.index, 1)
  f.denied = false; f.frame = { pane: 'items', itemId: null, overlay: '' }; f.flush()
  assert.equal(f.frame.pane, 'items')
})

test('closing settings restores the detail underneath without an extra duplicate page', () => {
  const f = fixture(); f.nav.start()
  f.frame = { pane: 'main', itemId: 'synthetic-a', overlay: '' }
  f.frame = { pane: 'main', itemId: 'synthetic-a', overlay: 'settings' }
  f.frame = { pane: 'main', itemId: 'synthetic-a', overlay: '' }; f.flush()
  assert.equal(f.view.history.state.__wardenPhoneNavigation.index, 1)
  f.nav.back(); f.flush(); assert.equal(f.frame.pane, 'items')
})

test('locking drops private frames and collapses owned history; late events cannot reopen an item', () => {
  const f = fixture(); f.nav.start(); f.frame = { pane: 'main', itemId: 'synthetic-a', overlay: '' }
  const stale = structuredClone(f.view.history.state)
  f.nav.stop(); f.flush(); f.pop(stale)
  assert.equal(f.nav.active, false); assert.equal(f.applied.length, 0)
  f.frame = { pane: 'items', itemId: null, overlay: '' }; f.nav.start()
  f.pop(stale); assert.equal(f.applied.length, 0)
})

test('a rapid relogin waits for the old history collapse and reads only the new vault view', () => {
  const f = fixture(); f.nav.start(); f.frame = { pane: 'main', itemId: 'synthetic-old', overlay: '' }
  f.nav.stop(); f.frame = { pane: 'items', itemId: null, overlay: '' }; f.nav.start(); f.flush()
  assert.equal(f.nav.active, true); assert.equal(f.frame.itemId, null)
  assert.equal(f.view.history.state.__wardenPhoneNavigation.key, 'document-2')
})

test('foreign and malformed history states cannot apply a private snapshot', () => {
  const f = fixture(); f.nav.start(); f.frame = { pane: 'main', itemId: 'synthetic-a', overlay: '' }
  const valid = f.view.history.state.__wardenPhoneNavigation
  for (const value of [null, {}, { __wardenPhoneNavigation: { ...valid, key: 'other' } },
    { __wardenPhoneNavigation: { ...valid, index: -1 } }, { __wardenPhoneNavigation: { ...valid, index: 1.5 } },
    { __wardenPhoneNavigation: { ...valid, index: 1000 } }]) f.pop(value)
  assert.equal(f.applied.length, 0)
})

test('an unavailable History API does not break the usable vault interface', () => {
  const f = fixture(); f.view.history.replaceState = () => { throw new Error('synthetic blocked API') }
  assert.doesNotThrow(() => f.nav.start())
  assert.equal(f.nav.active, false)
  assert.doesNotThrow(() => f.nav.visit({ pane: 'main', itemId: 'synthetic', overlay: '' }))
})

test('closing a dialog during the blocked-Back repair still returns to its existing underlying page', () => {
  const f = fixture(); f.nav.start()
  f.frame = { pane: 'main', itemId: 'synthetic-a', overlay: '' }
  f.frame = { pane: 'main', itemId: 'synthetic-a', overlay: 'settings' }; f.denied = true
  f.view.history.go(-1); f.tick()
  f.denied = false; f.frame = { pane: 'main', itemId: 'synthetic-a', overlay: '' }; f.flush()
  assert.equal(f.view.history.state.__wardenPhoneNavigation.index, 1)
  assert.equal(f.frame.itemId, 'synthetic-a')
})

test('a new entry selected while returning to the list is retained instead of overwritten by the pending Back', () => {
  const f = fixture(); f.nav.start()
  f.frame = { pane: 'main', itemId: 'synthetic-a', overlay: '' }
  f.frame = { pane: 'items', itemId: null, overlay: '' }
  f.frame = { pane: 'main', itemId: 'synthetic-b', overlay: '' }; f.flush()
  assert.equal(f.frame.itemId, 'synthetic-b')
  assert.equal(f.view.history.state.__wardenPhoneNavigation.index, 1)
})

test('locking during a pending Back discards queued private frames before another vault can start', () => {
  const f = fixture(); f.nav.start()
  f.frame = { pane: 'main', itemId: 'synthetic-a', overlay: '' }
  f.frame = { pane: 'items', itemId: null, overlay: '' }
  f.frame = { pane: 'main', itemId: 'synthetic-b', overlay: '' }
  f.nav.stop(); f.frame = { pane: 'items', itemId: null, overlay: '' }; f.nav.start(); f.flush()
  assert.equal(f.nav.active, true)
  assert.equal(f.frame.itemId, null)
  assert.equal(f.applied.length, 0)
})

test('Back closes a category menu before navigating away from its underlying list', () => {
  const f = fixture(); f.nav.start()
  f.frame = { pane: 'items', itemId: null, overlay: 'category' }
  f.nav.back(); f.flush()
  assert.equal(f.frame.pane, 'items')
  assert.equal(f.frame.overlay, '')
  assert.equal(f.view.history.state.__wardenPhoneNavigation.index, 0)
})
