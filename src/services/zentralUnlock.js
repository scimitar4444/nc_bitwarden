import {
  decryptRsaPrivateKey,
  symmetricKeyToBuffer,
} from './crypto.js'

export const ZENTRAL_LOCK_EVENT = 'missionleben-warden-locked'
export const ZENTRAL_ENTRY_URL = 'https://nextcloud.mission-leben.de/apps/nc_bitwarden/'
const FEATURE_ENABLED = typeof import.meta.env !== 'undefined'
  && import.meta.env.VITE_WARDEN_ZENTRAL_UNLOCK_PROTOTYPE === 'true'
const RESUME_ENABLED = typeof import.meta.env !== 'undefined'
  && import.meta.env.VITE_WARDEN_ZENTRAL_SESSION_RESUME_PROTOTYPE === 'true'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
const ERROR_CODES = new Set([
  'FEATURE_DISABLED', 'UNSUPPORTED', 'INVALID_REQUEST', 'SESSION_LOCKED',
  'PERSONAL_MODE_REQUIRED', 'ACCOUNT_MISMATCH', 'CONTEXT_EXPIRED',
  'CONTEXT_UNAVAILABLE', 'NOT_BOUND', 'KEY_REVISION_CHANGED', 'ALREADY_BOUND',
  'CANCELLED', 'STALE_REQUEST', 'INTERNAL_ERROR',
  'APP_ACCESS_DENIED', 'APP_ACCESS_UNAVAILABLE',
])

function failure(code) {
  const error = new Error(code)
  error.code = code
  return error
}

function exactKeys(value, keys) {
  return value !== null && typeof value === 'object'
    && !Array.isArray(value)
    && Object.keys(value).sort().join(',') === [...keys].sort().join(',')
}

export function eraseZentralKey(key) {
  for (const part of [key?.encKey, key?.macKey]) {
    if (part instanceof ArrayBuffer) {
      new Uint8Array(part).fill(0)
    }
  }
}

export function encodeZentralKey(key) {
  const bytes = new Uint8Array(symmetricKeyToBuffer(key))
  try {
    return btoa(String.fromCharCode(...bytes))
      .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '')
  } finally {
    bytes.fill(0)
  }
}

export function decodeZentralKey(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{86}$/u.test(value)) {
    throw failure('INVALID_REQUEST')
  }
  const bytes = Uint8Array.from(
    atob(value.replaceAll('-', '+').replaceAll('_', '/') + '=='),
    character => character.charCodeAt(0),
  )
  try {
    if (bytes.length !== 64 || btoa(String.fromCharCode(...bytes))
      .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '') !== value) {
      throw failure('INVALID_REQUEST')
    }
    return { encKey: bytes.slice(0, 32).buffer, macKey: bytes.slice(32).buffer }
  } finally {
    bytes.fill(0)
  }
}

export class ZentralUnlockClient {
  constructor({ view, enabled = false, resumeEnabled = false, timeoutMs = 20_000, confirmationTimeoutMs = 60_000 }) {
    this.view = view
    this.enabled = enabled
    this.resumeEnabled = resumeEnabled
    this.timeoutMs = timeoutMs
    this.confirmationTimeoutMs = confirmationTimeoutMs
    this.pending = new Map()
    this.generation = 0
    this.boundBridge = null
    this.invalidate = this.invalidate.bind(this)
    this.onVisibility = () => {
      if (view.document?.visibilityState === 'hidden') this.invalidate()
    }
    if (enabled && view) {
      view.addEventListener('pagehide', this.invalidate)
      view.addEventListener(ZENTRAL_LOCK_EVENT, this.invalidate)
      view.document?.addEventListener('visibilitychange', this.onVisibility)
    }
  }

  get available() {
    try {
      const current = new URL(this.view.location.href)
      const allowed = new URL(ZENTRAL_ENTRY_URL)
      return this.enabled && this.view === this.view.top
        && current.origin === allowed.origin
        && current.pathname.replace(/\/$/u, '') === allowed.pathname.replace(/\/$/u, '')
        && !current.search && !current.hash && !current.username && !current.password
        && typeof this.view.MissionLebenWarden?.postMessage === 'function'
    } catch {
      return false
    }
  }

  get resumeAvailable() {
    if (!this.available || !this.resumeEnabled) return false
    const agent = this.view.navigator?.userAgent
    if (typeof agent !== 'string') return false
    // These tokens select a protocol attempt; only native grants authorize it.
    return ['MissionLebenWardenRelay/', 'MissionLebenWardenResume/'].every(prefix => {
      const versions = agent.split(/\s+/u).filter(token => token.startsWith(prefix))
      return versions.length === 1 && versions[0] === `${prefix}1`
    })
  }

  invalidate() {
    this.generation++
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer)
      reject(failure('STALE_REQUEST'))
    }
    this.pending.clear()
  }

  dispose() {
    this.invalidate()
    this.view?.removeEventListener('pagehide', this.invalidate)
    this.view?.removeEventListener(ZENTRAL_LOCK_EVENT, this.invalidate)
    this.view?.document?.removeEventListener('visibilitychange', this.onVisibility)
    if (this.boundBridge) this.boundBridge.onmessage = null
    this.enabled = false
  }

  async request(operation, key = null) {
    if (!this.available) throw failure('UNSUPPORTED')
    if (!['capabilities', 'status', 'enroll', 'unlock', 'resume', 'forget'].includes(operation)
      || (operation === 'enroll') !== Boolean(key)) {
      throw failure('INVALID_REQUEST')
    }
    if (operation === 'resume' && !this.resumeAvailable) throw failure('UNSUPPORTED')
    if (this.pending.size >= 4) throw failure('INVALID_REQUEST')
    const requestId = globalThis.crypto.randomUUID()
    const request = { version: 1, requestId, operation }
    if (key) request.userKey = encodeZentralKey(key)
    const bridge = this.view.MissionLebenWarden
    if (this.boundBridge !== bridge) {
      if (this.boundBridge) this.boundBridge.onmessage = null
      this.boundBridge = bridge
      bridge.onmessage = event => this.receive(event?.data)
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId)
        reject(failure('CONTEXT_EXPIRED'))
      }, ['enroll', 'forget'].includes(operation) ? this.confirmationTimeoutMs : this.timeoutMs)
      this.pending.set(requestId, {
        operation, resolve, reject, timer,
        generation: this.generation,
        url: this.view.location.href,
      })
      try {
        bridge.postMessage(JSON.stringify(request))
      } catch {
        clearTimeout(timer)
        this.pending.delete(requestId)
        reject(failure('CONTEXT_UNAVAILABLE'))
      }
    })
  }

  receive(raw) {
    if (typeof raw !== 'string') return
    let response
    try { response = JSON.parse(raw) } catch { return }
    if (typeof response?.requestId !== 'string' || !UUID.test(response.requestId)) return
    const pending = this.pending.get(response.requestId)
    if (!pending) return
    this.pending.delete(response.requestId)
    clearTimeout(pending.timer)
    if (!this.available || pending.generation !== this.generation
      || pending.url !== this.view.location.href) {
      pending.reject(failure('STALE_REQUEST'))
      return
    }
    try {
      if (new TextEncoder().encode(raw).length > 4096 || response.version !== 1
        || typeof response.ok !== 'boolean'
        || !exactKeys(response, ['version', 'requestId', 'ok', response.ok ? 'result' : 'error'])) {
        throw failure('INVALID_REQUEST')
      }
      if (!response.ok) {
        const code = exactKeys(response.error, ['code'])
          && ERROR_CODES.has(response.error.code)
          ? response.error.code
          : 'INTERNAL_ERROR'
        throw failure(code)
      }
      const result = response.result
      let valid = false
      switch (pending.operation) {
        case 'capabilities':
          valid = result?.supported === true
            && (exactKeys(result, ['supported'])
              || (exactKeys(result, ['supported', 'ssoRelayVersion'])
                && [0, 1].includes(result.ssoRelayVersion)))
          break
        case 'status':
          valid = exactKeys(result, ['bound', 'requiresRelink'])
            && typeof result.bound === 'boolean' && typeof result.requiresRelink === 'boolean'
          break
        case 'enroll':
        case 'forget':
          valid = exactKeys(result, ['bound']) && result.bound === (pending.operation === 'enroll')
          break
        case 'resume':
        case 'unlock': {
          if (exactKeys(result, ['userKey'])) {
            const key = decodeZentralKey(result.userKey)
            eraseZentralKey(key)
            valid = true
          }
          break
        }
      }
      if (!valid) throw failure('INVALID_REQUEST')
      pending.resolve(result)
    } catch (error) {
      pending.reject(failure(ERROR_CODES.has(error.code) ? error.code : 'INVALID_REQUEST'))
    }
  }
}

export async function tryZentralUnlock(client, readSync) {
  return tryNativeUnlock(client, readSync, 'unlock')
}

export async function tryZentralResume(client, readSync) {
  if (!client?.resumeAvailable) return null
  return tryNativeUnlock(client, readSync, 'resume')
}

async function tryNativeUnlock(client, readSync, operation) {
  if (!client?.available) return null
  const generation = client.generation
  let result
  try {
    // Native unlock already performs a fresh verified-context/status check.
    result = await client.request(operation)
  } catch (error) {
    if (['NOT_BOUND', 'KEY_REVISION_CHANGED'].includes(error.code)) return null
    throw error
  }
  const masterKey = decodeZentralKey(result.userKey)
  let successful = false
  try {
    const initialSync = await readSync()
    const profile = initialSync.Profile ?? initialSync.profile
    if (generation !== client.generation || !client.available) throw failure('STALE_REQUEST')
    // Check the key against authenticated encrypted provider data before opening.
    const encryptedPrivateKey = profile?.PrivateKey ?? profile?.privateKey
    if (!encryptedPrivateKey) throw failure('CONTEXT_UNAVAILABLE')
    try { await decryptRsaPrivateKey(encryptedPrivateKey, masterKey) } catch {
      throw failure('KEY_REVISION_CHANGED')
    }
    if (generation !== client.generation || !client.available) throw failure('STALE_REQUEST')
    successful = true
    return { masterKey, initialSync }
  } finally {
    if (!successful) eraseZentralKey(masterKey)
  }
}

let sharedClient = null

export function getZentralUnlockClient() {
  if (!FEATURE_ENABLED || typeof window === 'undefined') return null
  sharedClient ??= new ZentralUnlockClient({ view: window, enabled: true, resumeEnabled: RESUME_ENABLED })
  return sharedClient
}
