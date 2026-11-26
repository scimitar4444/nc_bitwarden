import { deriveMasterKey } from './kdf.js'
import { makeMasterPasswordHash } from './crypto.js'

/** Protected-action state is kept only for this dialog and cleared on close. */
export class NativeTwoFactorSetup {
  constructor({ api, accountId, current = () => true, derive = deriveMasterKey, hash = makeMasterPasswordHash }) {
    Object.assign(this, { api, accountId, current, derive, hash })
    this.alive = true
    this.masterHash = ''
    this.secret = ''
    this.verification = ''
    this.activated = false
  }

  valid() { return this.alive && this.current() }

  dispose() {
    this.alive = false
    this.masterHash = ''
    this.secret = ''
    this.verification = ''
  }

  async begin(password) {
    if (!this.valid()) return null
    this.masterHash = ''; this.secret = ''; this.verification = ''
    const parameters = await this.api.getOwnTwoFactorParameters()
    if (!this.valid()) return null
    if (parameters.accountId !== this.accountId || !parameters.email) throw new Error('ACCOUNT_CHANGED')
    const kdf = parameters.kdf
    const type = kdf?.Kdf ?? kdf?.kdf
    const iterations = kdf?.KdfIterations ?? kdf?.kdfIterations
    if (type === undefined || iterations === undefined) throw new Error('MISSING_ACCOUNT_KDF')
    if (Number(type) === 1 && ((kdf.KdfMemory ?? kdf.kdfMemory) === undefined
      || (kdf.KdfParallelism ?? kdf.kdfParallelism) === undefined)) throw new Error('MISSING_ACCOUNT_KDF')
    let key
    try {
      key = await this.derive(password, parameters.email, kdf)
      if (!this.valid()) return null
      this.masterHash = await this.hash(key, password)
      password = ''
      if (!this.valid()) { this.masterHash = ''; return null }
      const result = await this.api.beginAuthenticatorSetup(this.masterHash, this.accountId)
      if (!this.valid()) return null
      const authenticator = result.authenticator ?? result.Authenticator
      this.activated = (authenticator?.enabled ?? authenticator?.Enabled) === true
      if (this.activated) return { alreadyEnabled: true, recoveryCode: await this.recovery() }
      const secret = authenticator?.key ?? authenticator?.Key
      const verification = result.userVerificationToken ?? result.UserVerificationToken
      if (!/^[A-Z2-7]{32}$/.test(secret) || !verification) throw new Error('INVALID_AUTHENTICATOR_RESPONSE')
      this.secret = secret
      this.verification = verification
      const uri = 'otpauth://totp/' + encodeURIComponent('Warden:' + parameters.email)
        + '?secret=' + secret + '&issuer=Warden&algorithm=SHA1&digits=6&period=30'
      return { alreadyEnabled: false, uri }
    } catch (error) {
      if (!this.activated) this.masterHash = ''
      throw error
    } finally {
      // Release the function's password reference on both success and failure.
      // eslint-disable-next-line no-useless-assignment
      password = ''
      if (key instanceof ArrayBuffer) new Uint8Array(key).fill(0)
    }
  }

  async activate(code) {
    if (!this.valid() || !this.secret || !this.verification || !/^[0-9]{6}$/.test(code)) throw new Error('INVALID_AUTHENTICATOR_CODE')
    await this.api.activateAuthenticator({ key: this.secret, token: code, userVerificationToken: this.verification, accountId: this.accountId })
    if (!this.valid()) return null
    this.activated = true
    this.secret = ''
    this.verification = ''
    return this.recovery()
  }

  async recovery() {
    if (!this.valid() || !this.activated || !this.masterHash) throw new Error('SECURITY_SETUP_CLOSED')
    const result = await this.api.getTwoFactorRecoveryCode(this.masterHash, this.accountId)
    if (!this.valid()) return null
    const code = result.code ?? result.Code
    if (!code || typeof code !== 'string') throw new Error('RECOVERY_CODE_UNAVAILABLE')
    this.masterHash = ''
    return code
  }
}
