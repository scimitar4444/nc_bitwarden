import axios from '@nextcloud/axios'
import { generateUrl } from '@nextcloud/router'
import { scopedRequestOptions } from '../utils/vaultScope.js'
import { createInFlightRead } from '../utils/inFlightRead.js'
import {
  isWardenSessionExpiredError,
  WARDEN_SESSION_EXPIRED_EVENT,
} from '../utils/sessionExpiry.js'

// Local wrapper: never mutate shared Axios defaults or another app's requests.
const vaultHttp = {
  get: (url, options) => axios.get(url, scopedRequestOptions(options)),
  post: (url, data, options) => axios.post(url, data, scopedRequestOptions(options)),
  put: (url, data, options) => axios.put(url, data, scopedRequestOptions(options)),
  delete: (url, options) => axios.delete(url, scopedRequestOptions(options)),
}

const base = (path) => generateUrl(`/apps/nc_bitwarden${path}`)
const settingsRead = createInFlightRead(
  async () => (await vaultHttp.get(base('/settings'))).data,
  () => typeof document === 'undefined' ? null : document.head?.getAttribute('data-user'),
)

axios.interceptors.response.use(
  response => response,
  exception => {
    if (
      typeof window !== 'undefined'
      && isWardenSessionExpiredError(exception)
    ) {
      settingsRead.invalidate()
      window.dispatchEvent(
        new CustomEvent(
          WARDEN_SESSION_EXPIRED_EVENT,
          {
            detail: {
              message:
                exception?.response?.data?.error
                ?? exception?.response?.data?.message
                ?? '',
            },
          },
        ),
      )
    }

    return Promise.reject(exception)
  },
)

export const VaultwardenApi = {
  getSettings() { return settingsRead.read() },
  async saveSettings(data) {
    settingsRead.invalidate()
    try {
      return (await vaultHttp.post(base('/settings'), data)).data
    } finally {
      settingsRead.invalidate()
    }
  },
  async getPreferences() {
    return (
      await vaultHttp.get(base('/settings/preferences'))
    ).data
  },
  async savePreferences(preferences) {
    settingsRead.invalidate()
    try {
      return (
        await vaultHttp.post(
          base('/settings/preferences'),
          { preferences },
        )
      ).data
    } finally {
      settingsRead.invalidate()
    }
  },

  async getPasskeyUnlockConfig() {
    return (
      await vaultHttp.get(base('/passkey-unlock'))
    ).data
  },

  async savePasskeyUnlockConfig(config) {
    return (
      await vaultHttp.post(
        base('/passkey-unlock'),
        { config },
      )
    ).data
  },

  async deletePasskeyUnlockConfig() {
    return (
      await vaultHttp.delete(base('/passkey-unlock'))
    ).data
  },

  async getAdminSettings() {
    return (
      await vaultHttp.get(base('/admin-settings'))
    ).data
  },

  async saveAdminSettings(data) {
    return (
      await vaultHttp.post(base('/admin-settings'), data)
    ).data
  },

  async getCurrentUserProfile() {
    const userId = document.head?.getAttribute('data-user')

    if (!userId) {
      return null
    }

    const response = await vaultHttp.get(
      generateUrl(`/ocs/v2.php/cloud/users/${encodeURIComponent(userId)}`),
      {
        headers: {
          'OCS-APIRequest': 'true',
        },
        params: {
          format: 'json',
        },
      },
    )

    return response.data?.ocs?.data ?? null
  },

  async prelogin(email) { return (await vaultHttp.post(base('/api/prelogin'), { email })).data },
  async login(email, passwordHash, twoFactorToken = null) {
    const data = { email, passwordHash }

    if (twoFactorToken) {
      data.twoFactorProvider = 0
      data.twoFactorToken = twoFactorToken
      data.twoFactorRemember = false
    }

    return (await vaultHttp.post(base('/api/login'), data)).data
  },
  async refresh() { return (await vaultHttp.post(base('/api/refresh'))).data },
  async logout() {
    settingsRead.invalidate()
    return (await vaultHttp.post(base('/api/logout'))).data
  },
  async setMasterPassword(data) {
    return (
      await vaultHttp.post(
        base('/api/accounts/set-password'),
        data,
      )
    ).data
  },

  async changeMasterPassword(data) {
    return (
      await vaultHttp.post(
        base('/api/accounts/password'),
        data,
      )
    ).data
  },

  async startSso(ssoRelayVersion) {
    return (
      await vaultHttp.post(base('/sso/start'), ssoRelayVersion === 1 ? { ssoRelayVersion: 1 } : undefined)
    ).data
  },

  async completeSsoTwoFactor(twoFactorToken) {
    return (
      await vaultHttp.post(
        base('/api/sso/two-factor'),
        { twoFactorToken },
      )
    ).data
  },

  async getSsoResult() {
    return (
      await vaultHttp.get(base('/api/sso/result'))
    ).data
  },

  async sync(options = {}) { return (await vaultHttp.get(base('/api/sync'), options)).data },
  async getCiphers() { return (await vaultHttp.get(base('/api/ciphers'))).data },
  async getCipher(id) {
    return (
      await vaultHttp.get(base(`/api/ciphers/${id}`))
    ).data
  },
  async createCipher(data, options = {}) {
    return (
      await vaultHttp.post(base('/api/ciphers'), data, options)
    ).data
  },

  async createOrganizationCipher(data) {
    return (
      await vaultHttp.post(base('/api/ciphers/create'), data)
    ).data
  },

  async shareCipher(id, data) {
    return (
      await vaultHttp.post(
        base(`/api/ciphers/${id}/share`),
        data,
      )
    ).data
  },

  async updateCipherCollections(id, collectionIds) {
    return (
      await vaultHttp.post(
        base(`/api/ciphers/${id}/collections`),
        { collectionIds },
      )
    ).data
  },

  async updateCipher(id, data) {
    return (
      await vaultHttp.put(base(`/api/ciphers/${id}`), data)
    ).data
  },
  async updateCipherPartial(id, data) {
    return (
      await vaultHttp.post(
        base(`/api/ciphers/${id}/partial`),
        data,
      )
    ).data
  },
  async trashCipher(id) {
    return (
      await vaultHttp.put(
        base(`/api/ciphers/${id}/delete`),
      )
    ).data
  },

  async restoreCipher(id) {
    return (
      await vaultHttp.put(
        base(`/api/ciphers/${id}/restore`),
      )
    ).data
  },

  async deleteCipher(id) {
    return (
      await vaultHttp.delete(
        base(`/api/ciphers/${id}`),
      )
    ).data
  },

  async createAttachment(id, data) {
    return (
      await vaultHttp.post(
        base(`/api/ciphers/${id}/attachment/v2`),
        data,
      )
    ).data
  },

  async uploadAttachment(
    id,
    attachmentId,
    encryptedData,
    encryptedFileName,
  ) {
    const formData = new FormData()

    formData.append(
      'data',
      new Blob(
        [encryptedData],
        { type: 'application/octet-stream' },
      ),
      encryptedFileName || 'data',
    )

    return (
      await vaultHttp.post(
        base(
          `/api/ciphers/${id}`
          + `/attachment/${attachmentId}`,
        ),
        formData,
      )
    ).data
  },

  async downloadAttachment(id, attachmentId) {
    return (
      await vaultHttp.get(
        base(
          `/api/ciphers/${id}`
          + `/attachment/${attachmentId}`,
        ),
        {
          responseType: 'arraybuffer',
        },
      )
    ).data
  },

  async deleteAttachment(id, attachmentId) {
    return (
      await vaultHttp.delete(
        base(
          `/api/ciphers/${id}`
          + `/attachment/${attachmentId}`,
        ),
      )
    ).data
  },

  async getFolders() { return (await vaultHttp.get(base('/api/folders'))).data },
  async createFolder(data) { return (await vaultHttp.post(base('/api/folders'), data)).data },
  async updateFolder(id, data) { return (await vaultHttp.post(base(`/api/folders/${id}`), data)).data },
  async deleteFolder(id) { return (await vaultHttp.post(base(`/api/folders/${id}/delete`))).data },

  async getCollectionDetails(organizationId, collectionId) {
    return (
      await vaultHttp.get(
        base(`/api/organizations/${organizationId}/collections/${collectionId}/details`),
      )
    ).data
  },

  async createCollection(organizationId, data) {
    return (
      await vaultHttp.post(
        base(`/api/organizations/${organizationId}/collections`),
        data,
      )
    ).data
  },

  async updateCollection(organizationId, collectionId, data) {
    return (
      await vaultHttp.post(
        base(`/api/organizations/${organizationId}/collections/${collectionId}`),
        data,
      )
    ).data
  },

  async deleteCollection(organizationId, collectionId) {
    return (
      await vaultHttp.post(
        base(`/api/organizations/${organizationId}/collections/${collectionId}/delete`),
      )
    ).data
  },
}
