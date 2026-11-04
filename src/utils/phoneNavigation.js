const MARKER = '__wardenPhoneNavigation'

// Only an opaque document-lifetime key and an integer enter browser history.
// Item IDs and view state stay in memory and are discarded when the vault locks.
export function createPhoneNavigation({ view, read, apply, blocked, onBlocked, newKey = () => crypto.randomUUID() }) {
  let key = null
  let index = 0
  let frames = []
  let applying = false
  let resetting = null
  let queuedStart = false
  let moving = false
  let queuedFrame = null
  const clean = frame => ({ pane: ['items', 'navigation', 'main'].includes(frame.pane) ? frame.pane : 'items',
    itemId: typeof frame.itemId === 'string' ? frame.itemId : null, overlay: String(frame.overlay || '') })
  const same = (a, b) => a?.pane === b?.pane && a?.itemId === b?.itemId && a?.overlay === b?.overlay
  const marker = () => view.history.state?.[MARKER]
  function write(replace = false) {
    const previous = view.history.state
    const state = previous && typeof previous === 'object' && !Array.isArray(previous) ? { ...previous } : {}
    state[MARKER] = { key, index }
    try {
      view.history[replace ? 'replaceState' : 'pushState'](state, '', view.location.href)
      return true
    } catch {
      key = null
      frames = []
      index = 0
      return false
    }
  }
  function start() {
    if (key) return
    if (resetting) { queuedStart = true; return }
    const initial = clean(read())
    key = newKey()
    index = 0
    frames = [{ pane: 'items', itemId: null, overlay: '' }]
    if (!write(true)) return
    visit(initial)
  }
  function move(target) {
    if (target === index || moving) return
    moving = true
    view.history.go(target - index)
  }
  function visit(value = read()) {
    if (!key || applying) return
    const frame = clean(value)
    if (moving) { queuedFrame = frame; return }
    if (same(frame, frames[index])) return
    if (frame.pane === 'items' && !frame.overlay) {
      frames[0] = frame
      move(0)
      return
    }
    // Closing an overlay returns to its existing underlying page, rather than
    // leaving a second detail page or a historical draft on the back stack.
    if (frames[index]?.overlay && !frame.overlay) {
      const previous = frames.slice(0, index).findLastIndex(candidate => same(candidate, frame))
      if (previous >= 0) { move(previous); return }
      frames[index] = frame
      write(true)
      return
    }
    frames = frames.slice(0, index + 1)
    frames.push(frame)
    index++
    write()
  }
  function back() {
    if (!key || moving) return
    if (blocked()) { onBlocked(); return }
    if (index > 0) move(index - 1)
  }
  function pop(event) {
    const target = event.state?.[MARKER]
    if (resetting && target?.key === resetting) {
      moving = false
      if (target.index > 0) { moving = true; view.history.go(-target.index); return }
      resetting = null
      if (queuedStart) { queuedStart = false; start() }
      return
    }
    if (!key || target?.key !== key || !Number.isSafeInteger(target.index) || !frames[target.index]) return
    const old = index
    moving = false
    if (target.index === old) {
      if (queuedFrame) { const next = queuedFrame; queuedFrame = null; visit(next) }
      return
    }
    if (blocked() && target.index !== old) {
      moving = true
      view.history.go(old - target.index)
      onBlocked()
      return
    }
    index = target.index
    if (queuedFrame) {
      const next = queuedFrame
      queuedFrame = null
      applying = true
      try { apply(next) } finally { applying = false }
      visit(next)
      return
    }
    // Never reconstruct a historical draft/dialog after it was closed.
    frames[index] = { ...frames[index], overlay: '' }
    applying = true
    try { apply(frames[index]) } finally { applying = false }
  }
  function stop() {
    queuedStart = false
    if (key && index > 0 && marker()?.key === key) {
      resetting = key
      if (!moving) view.history.go(-index)
    }
    key = null
    frames = []
    queuedFrame = null
    index = 0
    moving = false
  }
  view.addEventListener('popstate', pop)
  return { start, visit, back, stop, get active() { return key !== null },
    dispose() { stop(); view.removeEventListener('popstate', pop) } }
}
