/** In-memory enrollment. Organization keys remain in the unlocked client. */
export async function encryptOrganizationKeyForMember(organizationKey, member) {
  const { b64ToBuffer, bufferToB64, symmetricKeyToBuffer } = await import('./crypto.js')
  if (!member.publicKey || !/^[a-f0-9]{64}$/.test(member.publicKeyFingerprint)) {
    throw new Error('INVALID_ENROLLMENT_PUBLIC_KEY')
  }
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(member.publicKey)))
  const fingerprint = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('')
  if (fingerprint !== member.publicKeyFingerprint) throw new Error('ENROLLMENT_PUBLIC_KEY_CHANGED')
  const key = await crypto.subtle.importKey('spki', b64ToBuffer(member.publicKey),
    { name: 'RSA-OAEP', hash: 'SHA-1' }, false, ['encrypt'])
  if (key.algorithm.modulusLength < 2048) throw new Error('INVALID_ENROLLMENT_PUBLIC_KEY')
  const raw = symmetricKeyToBuffer(organizationKey)
  if (raw.byteLength !== 64) throw new Error('INVALID_ORGANIZATION_KEY')
  return '4.' + bufferToB64(await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, key, raw))
}

export class OrganizationEnrollmentAgent {
  constructor({ api, context, onState = () => {}, onEnrolled = async () => {},
    encrypt = encryptOrganizationKeyForMember,
    // Native browser timers require their Window receiver, not this agent.
    schedule = (callback, delay) => setTimeout(callback, delay), cancel = timer => clearTimeout(timer) }) {
    Object.assign(this, { api, context, onState, onEnrolled, encrypt, schedule, cancel })
    this.generation = 0
    this.timer = null
    this.running = false
    this.active = false
  }

  stop() {
    this.active = false
    this.generation++
    if (this.timer !== null) this.cancel(this.timer)
    this.timer = null
  }

  start() {
    if (this.active) return
    this.active = true
    this.generation++
    if (this.running) this.defer(1000)
    else void this.tick()
  }

  defer(delay) {
    if (this.active && this.timer === null) {
      this.timer = this.schedule(() => { this.timer = null; void this.tick() }, delay)
    }
  }

  async tick() {
    if (!this.active) return
    if (this.running) { this.defer(1000); return }
    const generation = this.generation
    const initial = { ...this.context() }
    const current = () => {
      const now = this.context()
      return this.active && this.generation === generation && now.enabled && now.unlocked
        && !now.loading && now.userId === initial.userId && now.revision === initial.revision
    }
    if (!initial.enabled || !initial.unlocked || initial.loading || !initial.userId) return
    this.running = true
    let interval = 60_000
    try {
      const ownOrg = initial.organizations.find(org => org.id === initial.organizationId)
      if (!ownOrg) {
        const result = await this.api.ensureOrganizationEnrollment()
        if (!current()) return
        this.onState(result.state)
        if (result.state === 'enrolled') {
          await this.onEnrolled()
        } else if (result.state === 'pending_confirmation') interval = 15_000
      } else if ([0, 1].includes(Number(ownOrg.type)) && initial.organizationKeys[ownOrg.id]) {
        const organizationKey = initial.organizationKeys[ownOrg.id]
        const result = await this.api.getOrganizationEnrollmentQueue()
        if (!current() || result.organizationId !== ownOrg.id || !Array.isArray(result.members)) return
        if (result.members.length > 10) throw new Error('INVALID_ENROLLMENT_BATCH')
        for (const member of result.members) {
          const key = await this.encrypt(organizationKey, member)
          if (!current() || this.context().organizationKeys[ownOrg.id] !== organizationKey) return
          await this.api.confirmOrganizationEnrollment([{
            membershipId: member.membershipId, accountId: member.accountId, subject: member.subject,
            publicKeyFingerprint: member.publicKeyFingerprint, key,
          }])
          if (!current()) return
        }
      }
    } catch {
      if (current()) this.onState('temporarily_unavailable')
    } finally {
      this.running = false
      if (current()) this.defer(interval)
    }
  }
}
