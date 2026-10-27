import { decryptCipher, encryptString } from './crypto.js'
import { ChromeImportError } from './chromeCsv.js'

const activeImports = new Set()
const markerKey = accountId => `nc_bitwarden:chrome-import-pending:${accountId}`
const value = (object, key) => object?.[key] ?? object?.[key[0].toUpperCase() + key.slice(1)]

async function checkedSnapshot(getSnapshot) {
  try {
    return await getSnapshot()
  } catch (error) {
    if (error instanceof ChromeImportError) throw error
    throw new ChromeImportError(Number(error?.response?.status) === 401 ? 'session' : 'snapshot')
  }
}

function credentialUri(uri) {
  try { return new URL(uri).href } catch { return String(uri ?? '') }
}

// Inspect only this account's personal entries, never organization keys or collections.
export async function personalImportSnapshot(sync, userKey, accountId) {
  const profile = value(sync, 'profile')
  if (!accountId || value(profile, 'id') !== accountId) throw new ChromeImportError('account')
  const ciphers = value(sync, 'ciphers')
  if (!Array.isArray(ciphers)) throw new ChromeImportError('snapshot')
  const items = []
  for (const cipher of ciphers) {
    if (value(cipher, 'organizationId') || Number(value(cipher, 'type')) !== 1) continue
    let item
    try {
      item = await decryptCipher(cipher, userKey)
    } catch {
      throw new ChromeImportError('snapshot')
    }
    if (item.decryptionFailed) throw new ChromeImportError('snapshot')
    items.push(item)
  }
  return items
}

export function personalSnapshotReader({ sync, getBinding }) {
  const initial = getBinding()
  const assertBinding = () => {
    const current = getBinding()
    if (current.accountId !== initial.accountId || current.userKey !== initial.userKey) {
      throw new ChromeImportError('account')
    }
  }
  return async () => {
    assertBinding()
    const response = await sync()
    assertBinding()
    return personalImportSnapshot(response, initial.userKey, initial.accountId)
  }
}

export function hasInterruptedChromeImport(storage, accountId) {
  try {
    return storage.getItem(markerKey(accountId)) !== null
  } catch {
    throw new ChromeImportError('storage')
  }
}

async function withImportLock(accountId, task) {
  if (activeImports.has(accountId)) throw new ChromeImportError('busy')
  activeImports.add(accountId)
  try {
    if (globalThis.navigator?.locks) {
      return await navigator.locks.request(
        `nc_bitwarden:chrome-import:${accountId}`,
        { ifAvailable: true },
        lock => {
          if (!lock) throw new ChromeImportError('busy')
          return task()
        },
      )
    }
    return await task()
  } finally {
    activeImports.delete(accountId)
  }
}

export async function acknowledgeChromeImport({ storage, accountId, getSnapshot }) {
  return withImportLock(accountId, async () => {
    await checkedSnapshot(getSnapshot)
    try {
      storage.removeItem(markerKey(accountId))
    } catch {
      throw new ChromeImportError('storage')
    }
  })
}

// Credential fingerprints are keyed, session-local and never persisted or logged.
async function createFingerprint() {
  const key = await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return async parts => {
    const digest = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(JSON.stringify(parts)))
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  }
}

async function credentialIndex(items, fingerprint) {
  const exact = new Set()
  const accounts = new Set()
  const trashed = new Set()
  for (const item of items) {
    for (const uri of item.login?.uris ?? []) {
      const url = credentialUri(uri.uri)
      const username = item.login?.username ?? ''
      const login = await fingerprint([url, username])
      if (item.deletedDate) {
        trashed.add(login)
        continue
      }
      accounts.add(login)
      exact.add(await fingerprint([url, username, item.login?.password ?? '']))
    }
  }
  return { exact, accounts, trashed }
}

function safeRow(entry, status, reason = '') {
  return {
    row: entry.row,
    name: entry.name,
    host: new URL(entry.url).hostname,
    username: entry.username,
    status,
    reason,
  }
}

async function classify(entries, index, fingerprint) {
  const rows = []
  // Include earlier CSV rows so repeated credentials are imported only once.
  const exact = new Set(index.exact)
  const accounts = new Set(index.accounts)
  for (const entry of entries) {
    const url = credentialUri(entry.url)
    const login = await fingerprint([url, entry.username])
    const credential = await fingerprint([url, entry.username, entry.password])
    let status = 'ready'
    let reason = ''
    if (index.trashed.has(login)) {
      status = 'conflict'
      reason = 'trash'
    } else if (exact.has(credential)) {
      status = 'duplicate'
    } else if (accounts.has(login)) {
      status = 'conflict'
      reason = 'changed'
    }
    rows.push(safeRow(entry, status, reason))
    exact.add(credential)
    accounts.add(login)
  }
  return rows
}

async function encryptedLogin(entry, userKey, accountId) {
  const encrypt = text => encryptString(text, userKey.encKey, userKey.macKey)
  return {
    type: 1,
    encryptedFor: accountId,
    organizationId: null,
    folderId: null,
    favorite: false,
    reprompt: 0,
    fields: [],
    name: await encrypt(entry.name),
    notes: await encrypt(entry.notes),
    login: {
      username: await encrypt(entry.username),
      password: await encrypt(entry.password),
      totp: null,
      uris: [{ uri: await encrypt(entry.url), match: null }],
    },
  }
}

export async function prepareChromeImport({ parsed, userKey, accountId, getSnapshot, createCipher, storage }) {
  if (typeof accountId !== 'string' || !accountId.trim() || !userKey?.encKey || !userKey?.macKey) throw new ChromeImportError('account')
  if (hasInterruptedChromeImport(storage, accountId)) throw new ChromeImportError('interrupted')
  const fingerprint = await createFingerprint()
  const total = parsed.total
  let entries = parsed.entries
  const invalid = parsed.invalid.map(row => ({ ...row, name: '', host: '', username: '', status: 'invalid' }))
  let rows = await classify(entries, await credentialIndex(await checkedSnapshot(getSnapshot), fingerprint), fingerprint)
  let running = false
  let finished = false
  let cancelled = false
  let stopped = ''
  let disposed = false

  function view() {
    const all = [...rows, ...invalid].sort((a, b) => a.row - b.row).map(row => ({ ...row }))
    return {
      rows: all,
      total,
      counts: Object.fromEntries(['ready', 'duplicate', 'conflict', 'invalid', 'imported', 'failed', 'unknown', 'notImported']
        .map(status => [status, all.filter(row => row.status === status).length])),
      running,
      finished,
      stopped,
    }
  }

  return {
    view,
    cancel() { cancelled = true },
    dispose() {
      disposed = true
      cancelled = true
      if (!running) entries = []
    },
    async run(onProgress = () => {}) {
      if (running || finished || disposed) throw new ChromeImportError('busy')
      running = true
      const publish = () => onProgress(view())
      try {
        return await withImportLock(accountId, async () => {
          if (hasInterruptedChromeImport(storage, accountId)) throw new ChromeImportError('interrupted')
          rows = await classify(entries, await credentialIndex(await checkedSnapshot(getSnapshot), fingerprint), fingerprint)
          publish()
          for (const [index, entry] of entries.entries()) {
            if (cancelled) { stopped = 'cancelled'; break }
            if (rows[index].status !== 'ready') continue
            const payload = await encryptedLogin(entry, userKey, accountId)
            if (cancelled) { stopped = 'cancelled'; break }
            try {
              // Contains no filename, CSV, login name, URL, password or fingerprint.
              storage.setItem(markerKey(accountId), JSON.stringify({ version: 1, startedAt: Date.now() }))
            } catch {
              throw new ChromeImportError('storage')
            }
            try {
              const response = await createCipher(payload)
              if (typeof value(response, 'id') !== 'string' || !value(response, 'id').trim()) throw new ChromeImportError('unknown')
              rows[index].status = 'imported'
            } catch (error) {
              const status = Number(error?.response?.status)
              if (error instanceof ChromeImportError && error.code === 'account') {
                rows[index].status = 'failed'
                rows[index].reason = 'account'
                stopped = 'account'
              } else if ([400, 401, 403, 404, 413, 422, 429].includes(status)) {
                rows[index].status = 'failed'
                rows[index].reason = status === 401 ? 'session' : 'rejected'
                if (status !== 400 && status !== 422) stopped = status === 401 ? 'session' : 'rejected'
              } else {
                rows[index].status = 'unknown'
                stopped = 'unknown'
                // Do not retry an unacknowledged write. The marker survives a reload/crash.
                break
              }
            }
            try {
              storage.removeItem(markerKey(accountId))
            } catch {
              throw new ChromeImportError('storage')
            }
            publish()
            if (stopped) break
          }
        })
      } finally {
        running = false
        finished = true
        rows = rows.map(row => row.status === 'ready' ? { ...row, status: 'notImported' } : row)
        entries = []
        publish()
      }
    },
  }
}
