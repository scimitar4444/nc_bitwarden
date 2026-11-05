export const PERSONAL_VAULT_ONLY = typeof import.meta.env !== 'undefined'
  && import.meta.env.VITE_WARDEN_ZENTRAL_UNLOCK_PROTOTYPE === 'true'
  && import.meta.env.VITE_WARDEN_ZENTRAL_PERSONAL_VAULT === 'true'

export function isPersonalItem(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return false
  const owners = Object.entries(item).filter(([key]) => key.toLowerCase() === 'organizationid')
  const collections = Object.entries(item).filter(([key]) => key.toLowerCase() === 'collectionids')
  return owners.length > 0 && owners.every(([, value]) => value === null || value === '')
    && collections.every(([, value]) => value === null || (Array.isArray(value) && value.length === 0))
}

// Defense before WebCrypto even if a stale server returned a full sync.
// The server performs the network response projection independently.
export function personalSync(sync) {
  return {
    Profile: { ...sync.Profile, Organizations: [] },
    UserDecryption: sync.UserDecryption ?? {},
    Folders: sync.Folders ?? [],
    Collections: [],
    Ciphers: (sync.Ciphers ?? []).filter(isPersonalItem),
  }
}

export function scopedRequestOptions(options, personalOnly = PERSONAL_VAULT_ONLY) {
  if (!personalOnly) return options
  return { ...options, headers: { ...options?.headers, 'X-Warden-Vault-Scope': 'personal' } }
}
