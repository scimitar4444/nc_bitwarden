<template>
  <div v-if="enabled && supported && eligible" class="bw-totp-capture">
    <NcButton :disabled="disabled || busy" @click="scan">
      {{ busy ? t('nc_bitwarden', 'Scanning…') : t('nc_bitwarden', 'Scan TOTP QR code') }}
    </NcButton>
    <NcButton v-if="busy" @click="reset">{{ t('nc_bitwarden', 'Cancel') }}</NcButton>
    <NcNoteCard v-if="message" type="info">{{ message }}</NcNoteCard>
  </div>
</template>

<script setup>
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { t } from '@nextcloud/l10n'
import NcButton from '@nextcloud/vue/components/NcButton'
import NcNoteCard from '@nextcloud/vue/components/NcNoteCard'
import { ZentralTotpScanner } from '../services/zentralTotpScanner.js'
import { parseScannedTotp } from '../utils/scannedTotp.js'
import { ZENTRAL_LOCK_EVENT } from '../services/zentralUnlock.js'

const props = defineProps({
  eligible: { type: Boolean, required: true },
  disabled: { type: Boolean, default: false },
  contextKey: { type: String, required: true },
  enabled: { type: Boolean, default: false },
})
const emit = defineEmits(['accept'])
const supported = ref(false)
const busy = ref(false)
const message = ref('')
const scanner = new ZentralTotpScanner({ view: window, enabled: props.enabled })
let revision = 0
let mounted = true

function reset() {
  revision++
  scanner.cancel()
  message.value = ''
  busy.value = false
}

function onVisibility() {
  if (document.visibilityState === 'hidden') reset()
}

async function scan() {
  if (!mounted || !props.enabled || !props.eligible || props.disabled || busy.value || !supported.value) return
  reset()
  const current = revision
  const contextKey = props.contextKey
  busy.value = true
  try {
    const result = await scanner.request('scanTotp')
    if (!mounted || current !== revision || contextKey !== props.contextKey
      || !props.enabled || !props.eligible || props.disabled) return
    const parsed = parseScannedTotp(result.uri)
    reset()
    emit('accept', parsed.uri)
    message.value = t('nc_bitwarden', 'QR code inserted. Save the item to keep it.')
  } catch (error) {
    if (!mounted || current !== revision) return
    const messages = {
      HOTP_UNSUPPORTED: t('nc_bitwarden', 'This is an HOTP code. Only time-based TOTP codes are supported.'),
      TOTP_MIGRATION_UNSUPPORTED: t('nc_bitwarden', 'This is an authenticator transfer QR code. Scan the single-account TOTP setup code instead.'),
      PERMISSION_DENIED: t('nc_bitwarden', 'Camera access was denied. You can enter the TOTP key manually.'),
      SCAN_TIMEOUT: t('nc_bitwarden', 'The scan timed out. Try again.'),
      INVALID_TOTP_QR: t('nc_bitwarden', 'This QR code is not a supported TOTP setup code.'),
      APP_ACCESS_DENIED: t('nc_bitwarden', 'Access to Warden or Vaultwarden was denied. The TOTP key was not adopted.'),
      APP_ACCESS_UNAVAILABLE: t('nc_bitwarden', 'Access could not be verified. Try again. Your form remains unchanged.'),
    }
    if (!['CANCELLED', 'STALE_REQUEST'].includes(error.code)) message.value = messages[error.code]
      ?? t('nc_bitwarden', 'The QR code could not be scanned. You can enter the TOTP key manually.')
  } finally {
    if (current === revision) busy.value = false
  }
}

watch(() => [props.enabled, props.eligible, props.disabled, props.contextKey], () => {
  reset()
  scanner.enabled = props.enabled
}, { flush: 'sync' })
onMounted(async () => {
  window.addEventListener(ZENTRAL_LOCK_EVENT, reset)
  window.addEventListener('pagehide', reset)
  document.addEventListener('visibilitychange', onVisibility)
  if (!props.enabled || !scanner.available || !props.eligible) return
  try {
    const result = await scanner.request('capabilities')
    if (mounted) supported.value = result.scanTotp
  } catch { /* Older clients retain manual entry with no camera prompt. */ }
})
onBeforeUnmount(() => {
  mounted = false
  reset()
  scanner.dispose()
  window.removeEventListener(ZENTRAL_LOCK_EVENT, reset)
  window.removeEventListener('pagehide', reset)
  document.removeEventListener('visibilitychange', onVisibility)
})
</script>

<style scoped>
.bw-totp-capture { display: flex; flex-wrap: wrap; gap: .5rem; }
</style>
