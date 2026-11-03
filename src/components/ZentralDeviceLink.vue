<template>
  <NcNoteCard v-if="supported" type="info" class="bw-device-link">
    <p>{{ message }}</p>
    <NcButton v-if="!bound && !requiresRelink" :disabled="busy || !masterPasswordVerified" @click="enroll">
      {{ t('nc_bitwarden', 'Connect this personal phone') }}
    </NcButton>
    <NcButton v-if="bound || requiresRelink" :disabled="busy" @click="forget">
      {{ t('nc_bitwarden', 'Disconnect this phone') }}
    </NcButton>
    <p v-if="notice">{{ notice }}</p>
  </NcNoteCard>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { t } from '@nextcloud/l10n'
import NcButton from '@nextcloud/vue/components/NcButton'
import NcNoteCard from '@nextcloud/vue/components/NcNoteCard'
import { getZentralUnlockClient } from '../services/zentralUnlock.js'

const props = defineProps({
  userKey: { type: Object, required: true },
  masterPasswordVerified: { type: Boolean, default: false },
})
const emit = defineEmits(['linked'])
const supported = ref(false)
const bound = ref(false)
const requiresRelink = ref(false)
const busy = ref(false)
const notice = ref('')
const client = getZentralUnlockClient()
let active = true
const message = computed(() => {
  if (requiresRelink.value) return t('nc_bitwarden', 'Unlock with the master password and reconnect this phone.')
  if (bound.value) return t('nc_bitwarden', 'This phone is connected to your vault.')
  return props.masterPasswordVerified
    ? t('nc_bitwarden', 'You can connect this personal phone after unlocking with the master password.')
    : t('nc_bitwarden', 'Unlock with the master password before connecting this phone.')
})

async function updateStatus() {
  const status = await client.request('status')
  if (!active) return
  bound.value = status.bound
  requiresRelink.value = status.requiresRelink
}

async function run(operation) {
  if (busy.value || !active || (operation === 'enroll' && !props.masterPasswordVerified)) return
  busy.value = true
  notice.value = ''
  try {
    await client.request(operation, operation === 'enroll' ? props.userKey : null)
    if (!active) return
    if (operation === 'enroll') emit('linked')
    await updateStatus()
  } catch (error) {
    if (active && !['CANCELLED', 'STALE_REQUEST'].includes(error.code)) {
      notice.value = t('nc_bitwarden', 'The phone connection could not be changed. Unlock Zentral and try again.')
    }
  } finally {
    if (active) busy.value = false
  }
}

function enroll() { return run('enroll') }
function forget() { return run('forget') }

onMounted(async () => {
  if (!client?.available) return
  try {
    await client.request('capabilities')
    await updateStatus()
    if (active) supported.value = true
  } catch {
    // Unsupported/disabled builds keep the normal vault interface unchanged.
  }
})
onBeforeUnmount(() => { active = false })
</script>
