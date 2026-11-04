const AUTHORIZE = 'https://id.mission-leben.de/application/o/authorize/'
const PRIVATE_CALLBACK = 'https://pw.mission-leben.de/identity/connect/oidc-signin'
const pendingStarts = new WeakSet()

function fail(code) {
  return Object.assign(new Error(code), { code })
}

/** No navigation or popup until capability, generation and backend agree. */
export async function startZentralSsoRelay(client, start, { reauthenticate = false, confirmNavigation = async () => false } = {}) {
  if (!client || typeof client !== 'object' || pendingStarts.has(client)) throw fail('STALE_REQUEST')
  pendingStarts.add(client)
  try {
    const generation = client?.generation
    const current = () => client?.available && client.generation === generation
    if (!current()) throw fail('STALE_REQUEST')
    if (reauthenticate) {
      const confirmed = await confirmNavigation()
      if (!current()) throw fail('STALE_REQUEST')
      if (!confirmed) throw fail('CANCELLED')
    }
    const capabilities = await client.request('capabilities')
    if (!current()) throw fail('STALE_REQUEST')
    if (capabilities?.supported !== true || capabilities.ssoRelayVersion !== 1) {
      throw fail('RELAY_UPDATE_REQUIRED')
    }
    const result = await start()
    if (!current()) throw fail('STALE_REQUEST')
    let url
    try { url = new URL(result?.url) } catch { throw fail('CONTEXT_UNAVAILABLE') }
    if (result.ssoRelayVersion !== 1 || url.origin + url.pathname !== AUTHORIZE
    || url.username || url.password || url.hash || url.port
    || url.searchParams.get('redirect_uri') !== PRIVATE_CALLBACK
    || url.searchParams.get('response_type') !== 'code'
    || ![null, 'query'].includes(url.searchParams.get('response_mode'))
    || [...url.searchParams.keys()].some((key, i, keys) => keys.indexOf(key) !== i)) {
      throw fail('CONTEXT_UNAVAILABLE')
    }
    return result
  } finally {
    pendingStarts.delete(client)
  }
}
