/** Share only a currently running read in the same document/user scope. */
export function createInFlightRead(load, getScope) {
  let pending = null
  let pendingScope = null

  function invalidate() {
    pending = null
    pendingScope = null
  }

  function read() {
    const scope = getScope()
    if (typeof scope !== 'string' || scope === '') return Promise.resolve().then(load)
    if (pending && pendingScope === scope) return pending

    const current = Promise.resolve().then(load).finally(() => {
      if (pending === current) invalidate()
    })
    pending = current
    pendingScope = scope
    return current
  }

  return { read, invalidate }
}
