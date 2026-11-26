<template>
  <NcDialog
    :name="t('nc_bitwarden', 'Set up two-step login')"
    size="small"
    :close-on-click-outside="false"
    @closing="close"
  >
    <div class="bw-two-factor-setup">
      <NcNoteCard v-if="error" type="error">
        {{ error }}
      </NcNoteCard>
      <template v-if="phase === 'password'">
        <p>{{ t('nc_bitwarden', 'Your organization requires an authenticator before you can join. Confirm your master password to start.') }}</p>
        <NcPasswordField
          v-model="password"
          :label="t('nc_bitwarden', 'Master password')"
          autocomplete="current-password"
          :disabled="busy"
          @keyup.enter="begin"
        />
      </template>
      <template v-else-if="phase === 'authenticator'">
        <p>{{ t('nc_bitwarden', 'Open your authenticator app, add an account and scan this QR code. Then enter the six-digit code.') }}</p>
        <img
          v-if="qrImage"
          class="bw-two-factor-qr"
          :src="qrImage"
          :alt="t('nc_bitwarden', 'Authenticator setup QR code')"
          width="224"
          height="224"
        >
        <NcTextField
          v-model="code"
          :label="t('nc_bitwarden', 'Six-digit verification code')"
          inputmode="numeric"
          autocomplete="one-time-code"
          :maxlength="6"
          :disabled="busy"
          @keyup.enter="activate"
        />
      </template>
      <template v-else>
        <NcNoteCard type="success">
          {{ t('nc_bitwarden', 'Two-step login is enabled.') }}
        </NcNoteCard>
        <p>{{ t('nc_bitwarden', 'Keep this recovery code in a safe place outside your vault. You will need it if you lose your authenticator.') }}</p>
        <code v-if="recoveryCode" class="bw-recovery-code">{{ recoveryCode }}</code>
        <NcCheckboxRadioSwitch v-if="recoveryCode" v-model="savedRecovery">
          {{ t('nc_bitwarden', 'I have saved the recovery code.') }}
        </NcCheckboxRadioSwitch>
      </template>
    </div>
    <template #actions>
      <NcButton v-if="phase !== 'recovery'" :disabled="busy" @click="close">
        {{ t('nc_bitwarden', 'Cancel') }}
      </NcButton>
      <NcButton
        v-if="phase === 'password'"
        variant="primary"
        :disabled="busy || !password"
        @click="begin">
        {{ t('nc_bitwarden', 'Continue') }}
      </NcButton>
      <NcButton
        v-else-if="phase === 'authenticator'"
        variant="primary"
        :disabled="busy || !/^[0-9]{6}$/.test(code)"
        @click="activate">
        {{ t('nc_bitwarden', 'Enable two-step login') }}
      </NcButton>
      <NcButton
        v-else-if="!recoveryCode"
        variant="primary"
        :disabled="busy"
        @click="retryRecovery">
        {{ t('nc_bitwarden', 'Load recovery code again') }}
      </NcButton>
      <NcButton
        v-else
        variant="primary"
        :disabled="!savedRecovery"
        @click="close">
        {{ t('nc_bitwarden', 'Continue organization enrollment') }}
      </NcButton>
    </template>
  </NcDialog>
</template>

<script setup>
import { onBeforeUnmount, ref, watch } from 'vue'
import { t } from '@nextcloud/l10n'
import QRCode from 'qrcode'
import NcButton from '@nextcloud/vue/components/NcButton'
import NcCheckboxRadioSwitch from '@nextcloud/vue/components/NcCheckboxRadioSwitch'
import NcDialog from '@nextcloud/vue/components/NcDialog'
import NcNoteCard from '@nextcloud/vue/components/NcNoteCard'
import NcPasswordField from '@nextcloud/vue/components/NcPasswordField'
import NcTextField from '@nextcloud/vue/components/NcTextField'
import { VaultwardenApi } from '../services/api.js'
import { NativeTwoFactorSetup } from '../services/nativeTwoFactorSetup.js'

const props = defineProps({ accountId: { type: String, required: true } })
const emit = defineEmits(['close', 'activated'])
const expectedAccount = props.accountId
const flow = new NativeTwoFactorSetup({ api: VaultwardenApi, accountId: expectedAccount,
  current: () => props.accountId === expectedAccount })
const password = ref(''); const code = ref(''); const error = ref('')
const phase = ref('password'); const busy = ref(false); const qrImage = ref('')
const recoveryCode = ref(''); const savedRecovery = ref(false)

function clear() {
  flow.dispose(); password.value = ''; code.value = ''; qrImage.value = ''; recoveryCode.value = ''
}
function close() {
  const activated = flow.activated
  clear()
  if (activated) emit('activated')
  emit('close')
}
watch(() => props.accountId, close)
onBeforeUnmount(clear)

async function begin() {
  if (busy.value || !password.value) return
  busy.value = true; error.value = ''
  const request = flow.begin(password.value)
  password.value = ''
  try {
    const result = await request
    if (!flow.valid() || !result) return
    if (result.alreadyEnabled) { phase.value = 'recovery'; recoveryCode.value = result.recoveryCode; return }
    qrImage.value = await QRCode.toDataURL(result.uri, { width: 224, margin: 2,
      color: { dark: '#000000', light: '#ffffff' } })
    if (!flow.valid()) { qrImage.value = ''; return }
    phase.value = 'authenticator'
  } catch {
    if (flow.activated) {
      phase.value = 'recovery'
      error.value = t('nc_bitwarden', 'Two-step login is enabled, but the recovery code could not be loaded. Please try again.')
    } else error.value = t('nc_bitwarden', 'Setup failed. Check your master password and try again.')
  } finally { busy.value = false }
}
async function activate() {
  if (busy.value || !/^[0-9]{6}$/.test(code.value)) return
  busy.value = true; error.value = ''
  try {
    recoveryCode.value = await flow.activate(code.value)
    if (!flow.valid()) return
    phase.value = 'recovery'; qrImage.value = ''; code.value = ''
  } catch {
    if (flow.activated) {
      phase.value = 'recovery'; qrImage.value = ''; code.value = ''
      error.value = t('nc_bitwarden', 'Two-step login is enabled, but the recovery code could not be loaded. Please try again.')
    } else error.value = t('nc_bitwarden', 'The verification code was not accepted. Try the current code from your authenticator app.')
  } finally { busy.value = false }
}
async function retryRecovery() {
  if (busy.value) return
  busy.value = true; error.value = ''
  try { recoveryCode.value = await flow.recovery() } catch { error.value = t('nc_bitwarden', 'The recovery code could not be loaded. Please try again.') } finally { busy.value = false }
}
</script>

<style scoped>
.bw-two-factor-setup { display: flex; flex-direction: column; gap: 16px; padding: 16px; }
.bw-two-factor-qr { align-self: center; background: #fff; max-width: 100%; }
.bw-recovery-code { display: block; padding: 12px; border: 1px solid var(--color-border); user-select: text; overflow-wrap: anywhere; }
</style>
