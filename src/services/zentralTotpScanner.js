import { ZENTRAL_ENTRY_URL, ZENTRAL_LOCK_EVENT } from './zentralUnlock.js'
import { parseScannedTotp } from '../utils/scannedTotp.js'

const CODES = new Set(['CANCELLED', 'PERMISSION_DENIED', 'UNSUPPORTED', 'SESSION_LOCKED',
  'PERSONAL_MODE_REQUIRED', 'INVALID_TOTP_QR', 'HOTP_UNSUPPORTED', 'TOTP_MIGRATION_UNSUPPORTED',
  'APP_ACCESS_DENIED', 'APP_ACCESS_UNAVAILABLE', 'INTERNAL_ERROR'])
const failure = code => Object.assign(new Error(code), { code })
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join(',') === [...keys].sort().join(',')

/** A separate, optional bridge; no extension of the key-release protocol. */
export class ZentralTotpScanner {
  constructor({ view, enabled = false, timeoutMs = 90_000 }) {
    this.view = view
    this.enabled = enabled
    this.timeoutMs = timeoutMs
    this.pending = null
    this.generation = 0
    this.cancel = this.cancel.bind(this)
    this.onVisibility = () => { if (view.document?.visibilityState === 'hidden') this.cancel() }
    view?.addEventListener('pagehide', this.cancel)
    view?.addEventListener(ZENTRAL_LOCK_EVENT, this.cancel)
    view?.document?.addEventListener('visibilitychange', this.onVisibility)
  }

  get available() {
    try {
      return this.enabled && this.view === this.view.top
        && this.view.location.href === ZENTRAL_ENTRY_URL
        && this.view.document?.visibilityState !== 'hidden'
        && typeof this.view.MissionLebenWardenTotp?.postMessage === 'function'
    } catch { return false }
  }

  request(operation) {
    if (!this.available) return Promise.reject(failure('UNSUPPORTED'))
    if (!['capabilities', 'scanTotp'].includes(operation) || this.pending) return Promise.reject(failure('INVALID_REQUEST'))
    const requestId = crypto.randomUUID()
    const bridge = this.view.MissionLebenWardenTotp
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.cancel('SCAN_TIMEOUT'), operation === 'capabilities' ? 3000 : this.timeoutMs)
      this.pending = { requestId, operation, resolve, reject, timer, bridge, generation: this.generation }
      bridge.onmessage = event => this.receive(event?.data)
      try { bridge.postMessage(JSON.stringify({ version: 1, requestId, operation })) } catch { this.cancel('UNSUPPORTED') }
    })
  }

  receive(raw) {
    if (typeof raw !== 'string') return
    if (raw.length > 16_384 || new TextEncoder().encode(raw).length > 16_384) { this.cancel('INVALID_REQUEST'); return }
    let message
    try { message = JSON.parse(raw) } catch { return }
    const pending = this.pending
    if (!pending || message?.requestId !== pending.requestId) return
    this.pending = null
    clearTimeout(pending.timer)
    pending.bridge.onmessage = null
    try {
      if (!this.available || pending.generation !== this.generation
        || pending.bridge !== this.view.MissionLebenWardenTotp) throw failure('STALE_REQUEST')
      if (message.version !== 1 || typeof message.ok !== 'boolean'
        || !exact(message, ['version', 'requestId', 'ok', message.ok ? 'result' : 'error'])) throw failure('INVALID_REQUEST')
      if (!message.ok) throw failure(exact(message.error, ['code']) && CODES.has(message.error.code) ? message.error.code : 'INTERNAL_ERROR')
      if (pending.operation === 'capabilities') {
        if (!exact(message.result, ['scanTotp']) || typeof message.result.scanTotp !== 'boolean') throw failure('INVALID_REQUEST')
      } else {
        if (!exact(message.result, ['uri'])) throw failure('INVALID_REQUEST')
        // Parse here before an untrusted string can enter any component state.
        parseScannedTotp(message.result.uri)
      }
      pending.resolve(message.result)
    } catch (error) { pending.reject(error) }
  }

  cancel(reason = 'STALE_REQUEST') {
    const code = typeof reason === 'string' ? reason : 'STALE_REQUEST'
    this.generation++
    const pending = this.pending
    this.pending = null
    if (!pending) return
    clearTimeout(pending.timer)
    pending.bridge.onmessage = null
    if (pending.operation === 'scanTotp') {
      // Cancellation reuses the scan id and receives no response or QR data.
      try { pending.bridge.postMessage(JSON.stringify({ version: 1, requestId: pending.requestId, operation: 'cancel' })) } catch { /* best effort */ }
    }
    pending.reject(failure(code))
  }

  dispose() {
    this.cancel()
    this.enabled = false
    this.view?.removeEventListener('pagehide', this.cancel)
    this.view?.removeEventListener(ZENTRAL_LOCK_EVENT, this.cancel)
    this.view?.document?.removeEventListener('visibilitychange', this.onVisibility)
  }
}
