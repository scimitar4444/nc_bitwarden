function invalid(code = 'INVALID_TOTP_QR') {
  throw Object.assign(new Error(code), { code })
}

function hasControls(value, includeSpace = false) {
  return [...value].some(character => character.charCodeAt(0) <= (includeSpace ? 32 : 31)
    || character.charCodeAt(0) === 127)
}

/** Strict QR-only parser. Errors must never echo the source or its secret. */
export function parseScannedTotp(source) {
  if (typeof source !== 'string' || source.length > 8192 || hasControls(source, true)) invalid()
  if (/^otpauth-migration:/iu.test(source)) invalid('TOTP_MIGRATION_UNSUPPORTED')
  if (/^otpauth:\/\/hotp(?:\/|\?|$)/iu.test(source)) invalid('HOTP_UNSUPPORTED')
  if (!/^otpauth:\/\/totp\//iu.test(source)) invalid()
  let url
  try { url = new URL(source) } catch { invalid() }
  if (url.protocol !== 'otpauth:' || url.hostname !== 'totp' || url.username || url.password || url.port || url.hash) invalid()
  const allowed = new Set(['secret', 'issuer', 'algorithm', 'digits', 'period'])
  const seen = new Set()
  for (const [key] of url.searchParams) {
    if (!allowed.has(key) || seen.has(key)) invalid()
    seen.add(key)
  }
  const rawSecret = url.searchParams.get('secret') ?? ''
  if (!/^[A-Z2-7]+={0,6}$/iu.test(rawSecret) || rawSecret.length > 1024) invalid()
  const secret = rawSecret.replace(/=+$/u, '').toUpperCase()
  const padding = [0, -1, 6, -1, 4, 3, -1, 1][secret.length % 8]
  if (padding < 0 || (rawSecret.includes('=') && rawSecret.length - secret.length !== padding)) invalid()
  let tail = 0; let bits = 0
  for (const char of secret) {
    tail = (tail << 5) | 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(char)
    bits += 5
    if (bits >= 8) { bits -= 8; tail &= (1 << bits) - 1 }
  }
  if (tail !== 0 || secret.length < 2) invalid()
  let label
  try { label = decodeURIComponent(url.pathname.slice(1)) } catch { invalid() }
  const queryIssuer = url.searchParams.get('issuer') ?? ''
  if (!label.trim() || label.length > 512 || queryIssuer.length > 256
    || hasControls(label + queryIssuer)) invalid()
  const separator = label.indexOf(':')
  const labelIssuer = separator < 0 ? '' : label.slice(0, separator).trim()
  const account = (separator < 0 ? label : label.slice(separator + 1)).trim()
  if (!account || (labelIssuer && queryIssuer && labelIssuer !== queryIssuer)) invalid()
  const issuer = queryIssuer || labelIssuer
  const algorithm = (url.searchParams.get('algorithm') ?? 'SHA1').toUpperCase()
  const digits = url.searchParams.get('digits') ?? '6'
  const period = url.searchParams.get('period') ?? '30'
  if (!['SHA1', 'SHA256', 'SHA512'].includes(algorithm) || !['6', '8'].includes(digits)
    || !/^[1-9][0-9]{0,2}$/u.test(period) || Number(period) > 300) invalid()
  const canonical = new URL('otpauth://totp/' + encodeURIComponent(label))
  canonical.searchParams.set('secret', secret)
  if (issuer) canonical.searchParams.set('issuer', issuer)
  canonical.searchParams.set('algorithm', algorithm)
  canonical.searchParams.set('digits', digits)
  canonical.searchParams.set('period', period)
  return { uri: canonical.href, account, issuer, algorithm, digits: Number(digits), period: Number(period) }
}
