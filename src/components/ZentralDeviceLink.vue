<template>
  <div
    v-if="visible"
    class="bw-device-link"
    :class="{ 'bw-device-link--setup': setupPrompt }"
  >
    <h3>
      {{ setupPrompt
        ? t('nc_bitwarden', 'Connect this phone to your vault')
        : t('nc_bitwarden', 'Personal phone') }}
    </h3>
    <p>{{ message }}</p>
    <NcButton
      v-if="!bound && !requiresRelink"
      variant="secondary"
      :disabled="busy || !masterPasswordVerified"
      @click="enroll"
    >
      {{ t('nc_bitwarden', 'Connect this personal phone') }}
    </NcButton>
    <NcButton
      v-if="bound || requiresRelink"
      variant="secondary"
      :disabled="busy"
      @click="forget"
    >
      {{ t('nc_bitwarden', 'Disconnect this phone') }}
    </NcButton>
    <p v-if="notice" role="status">{{ notice }}</p>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { t } from '@nextcloud/l10n'
import NcButton from '@nextcloud/vue/components/NcButton'
import { getZentralUnlockClient } from '../services/zentralUnlock.js'

const props = defineProps({
  userKey: { type: Object, required: true },
  masterPasswordVerified: { type: Boolean, default: false },
  setupPrompt: { type: Boolean, default: false },
})
const emit = defineEmits(['linked'])
const supported = ref(false)
const bound = ref(false)
const requiresRelink = ref(false)
const busy = ref(false)
const notice = ref('')
const client = getZentralUnlockClient()
let active = true
const visible = computed(() => supported.value && (!props.setupPrompt
  || (props.masterPasswordVerified && !bound.value && !requiresRelink.value)))
const message = computed(() => {
  if (requiresRelink.value) return t('nc_bitwarden', 'Unlock with the master password and reconnect this phone.')
  if (bound.value) return t('nc_bitwarden', 'This phone is connected to your vault.')
  if (props.setupPrompt) return t('nc_bitwarden', 'Connect once so Zentral can unlock this vault on this phone. Keep your master password safe.')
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
    const result = await client.request(operation, operation === 'enroll' ? props.userKey : null)
    if (!active) return
    // The native mutation is already committed. A failed follow-up read must
    // not report it as a failed enrollment or encourage repeating the mutation.
    bound.value = result.bound
    requiresRelink.value = false
    if (operation === 'enroll') emit('linked')
    try {
      await updateStatus()
    } catch (error) {
      if (active && !['CANCELLED', 'STALE_REQUEST'].includes(error.code)) {
        notice.value = t('nc_bitwarden', 'The change was saved. Reopen settings to check the phone connection.')
      }
    }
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

<style scoped>
.bw-device-link {
  padding-bottom: 1rem;
  margin-bottom: 1rem;
  border-bottom: 1px solid var(--color-border);
}

.bw-device-link h3,
.bw-device-link p {
  margin: 0 0 0.5rem;
}

.bw-device-link--setup {
  flex: 0 0 auto;
  padding: 0.65rem 0.75rem;
  margin: 0;
  background: var(--color-primary-element-light);
}

.bw-device-link--setup h3 {
  font-size: 1rem;
}

.bw-device-link--setup p {
  font-size: 0.875rem;
}
</style>
