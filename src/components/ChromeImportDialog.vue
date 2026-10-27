<template>
  <NcDialog
    :name="t('nc_bitwarden', 'Import Chrome passwords')"
    size="large"
    :no-close="working"
    :close-on-click-outside="false"
    @closing="close"
  >
    <div class="bw-chrome-import">
      <NcNoteCard type="info">
        <strong>{{ t('nc_bitwarden', 'Destination: personal vault') }}</strong>
        <p v-if="accountEmail">{{ accountEmail }}</p>
        <p>{{ t('nc_bitwarden', 'No entries will be shared with organizations or collections. Existing entries will not be changed.') }}</p>
      </NcNoteCard>
      <p>{{ t('nc_bitwarden', 'Choose the CSV exported by Chrome, for example from your personal U: drive. The file is read only in this browser. Only encrypted entries are sent to your vault.') }}</p>
      <p>{{ t('nc_bitwarden', 'Maximum: 5 MiB and 5,000 records. Passkeys and attachments are not included in a Chrome CSV.') }}</p>

      <NcNoteCard v-if="interrupted" type="warning">
        <strong>{{ t('nc_bitwarden', 'An earlier import has an uncertain result') }}</strong>
        <p>{{ t('nc_bitwarden', 'Do not import the file again yet. Close this dialog, refresh the vault and check which entries were saved. Contact IT if you are unsure.') }}</p>
        <label class="bw-chrome-import__review">
          <input v-model="reviewed" type="checkbox" :disabled="busy">
          {{ t('nc_bitwarden', 'I have checked the earlier import in my vault.') }}
        </label>
        <NcButton :disabled="!reviewed || busy" @click="acknowledge">
          {{ t('nc_bitwarden', 'Allow a new preview after checking') }}
        </NcButton>
      </NcNoteCard>

      <div class="bw-chrome-import__file">
        <strong>{{ t('nc_bitwarden', 'Chrome CSV file') }}</strong>
        <input
          ref="fileInput"
          type="file"
          accept=".csv,text/csv"
          hidden
          :disabled="busy || interrupted"
          @change="readFile"
        >
        <NcButton :disabled="busy || interrupted" @click="fileInput?.click()">
          {{ t('nc_bitwarden', 'Choose CSV file') }}
        </NcButton>
        <span>{{ selectedName }}</span>
      </div>
      <p v-if="reading" role="status">{{ t('nc_bitwarden', 'Reading file and checking the personal vault…') }}</p>
      <NcNoteCard v-if="error" type="error">{{ error }}</NcNoteCard>

      <template v-if="result">
        <h3>{{ result.finished ? t('nc_bitwarden', 'Import result') : t('nc_bitwarden', 'Import preview') }}</h3>
        <dl class="bw-chrome-import__counts" aria-live="polite">
          <dt>{{ t('nc_bitwarden', 'Records in file') }}</dt>
          <dd>{{ result.total }}</dd>
          <template v-for="status in countStatuses" :key="status">
            <dt>{{ labels[status] }}</dt>
            <dd>{{ result.counts[status] }}</dd>
          </template>
        </dl>
        <NcNoteCard v-if="result.counts.conflict" type="warning">
          {{ t('nc_bitwarden', 'Some logins already exist with a different password or are in the trash. They are skipped. Check these entries manually; nothing is overwritten.') }}
        </NcNoteCard>
        <p>{{ t('nc_bitwarden', 'Duplicate logins are skipped even if their names or notes differ. Passwords and note contents are never shown in this preview.') }}</p>
        <p v-if="working" role="status">{{ t('nc_bitwarden', 'Import in progress. Keep this tab open.') }}</p>
        <NcNoteCard v-if="result.stopped" type="warning">{{ messages[result.stopped] || messages.snapshot }}</NcNoteCard>
        <div class="bw-chrome-import__table">
          <table>
            <caption>{{ t('nc_bitwarden', 'First 50 records; the counts include the whole file.') }}</caption>
            <thead>
              <tr>
                <th>{{ t('nc_bitwarden', 'Record') }}</th>
                <th>{{ t('nc_bitwarden', 'Name') }}</th>
                <th>{{ t('nc_bitwarden', 'Website') }}</th>
                <th>{{ t('nc_bitwarden', 'Username') }}</th>
                <th>{{ t('nc_bitwarden', 'Status') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in result.rows.slice(0, 50)" :key="row.row">
                <td>{{ row.row }}</td>
                <td>{{ row.name || '—' }}</td>
                <td>{{ row.host || '—' }}</td>
                <td>{{ row.username || '—' }}</td>
                <td>{{ labels[row.status] }}<span v-if="row.reason">: {{ messages[row.reason] }}</span></td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-if="result.finished">
          {{ t('nc_bitwarden', 'The vault is refreshed after saved entries. In the Bitwarden extension, synchronize the same account to see them. After checking the result, delete the unencrypted CSV from U: and any other saved copies.') }}
        </p>
      </template>
    </div>
    <template #actions>
      <NcButton v-if="working" @click="stop">{{ t('nc_bitwarden', 'Stop after current entry') }}</NcButton>
      <NcButton :disabled="working" @click="close">{{ t('nc_bitwarden', 'Close') }}</NcButton>
      <NcButton
        variant="primary"
        :disabled="busy || interrupted || !result || result.finished || !result.counts.ready"
        @click="start"
      >
        {{ t('nc_bitwarden', 'Import into personal vault') }}
      </NcButton>
    </template>
  </NcDialog>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { t } from '@nextcloud/l10n'
import NcButton from '@nextcloud/vue/components/NcButton'
import NcDialog from '@nextcloud/vue/components/NcDialog'
import NcNoteCard from '@nextcloud/vue/components/NcNoteCard'
import { VaultwardenApi } from '../services/api.js'
import { ChromeImportError, readChromeCsvFile } from '../services/chromeCsv.js'
import {
  acknowledgeChromeImport,
  hasInterruptedChromeImport,
  personalSnapshotReader,
  prepareChromeImport,
} from '../services/chromeImport.js'

const props = defineProps({
  userKey: { type: Object, required: true },
  accountId: { type: String, required: true },
  accountEmail: { type: String, default: '' },
  api: { type: Object, default: () => VaultwardenApi },
})
const emit = defineEmits(['close', 'imported'])
const reading = ref(false)
const working = ref(false)
const busy = computed(() => reading.value || working.value)
const interrupted = ref(false)
const reviewed = ref(false)
const error = ref('')
const result = ref(null)
const fileInput = ref(null)
const selectedName = ref('')
let plan = null
let generation = 0
const storage = {
  getItem: key => window.localStorage.getItem(key),
  setItem: (key, value) => window.localStorage.setItem(key, value),
  removeItem: key => window.localStorage.removeItem(key),
}

const labels = {
  ready: t('nc_bitwarden', 'Ready to import'),
  duplicate: t('nc_bitwarden', 'Already present / duplicate'),
  conflict: t('nc_bitwarden', 'Needs manual review'),
  invalid: t('nc_bitwarden', 'Invalid record'),
  imported: t('nc_bitwarden', 'Imported'),
  failed: t('nc_bitwarden', 'Rejected'),
  unknown: t('nc_bitwarden', 'Result uncertain'),
  notImported: t('nc_bitwarden', 'Not imported'),
}
const countStatuses = computed(() => Object.keys(labels).filter(status => (
  result.value?.counts[status] || status === (result.value?.finished ? 'imported' : 'ready')
)))
const messages = {
  format: t('nc_bitwarden', 'The CSV is malformed. Export the passwords from Chrome again without editing the file in Excel.'),
  headers: t('nc_bitwarden', 'This is not a supported Chrome CSV. The name, url, username and password columns are required.'),
  size: t('nc_bitwarden', 'The file exceeds the limit of 5 MiB, 5,000 records or 100,000 characters per field.'),
  encoding: t('nc_bitwarden', 'The file could not be read as UTF-8. Choose the original CSV exported by Chrome.'),
  empty: t('nc_bitwarden', 'The file does not contain any login records.'),
  account: t('nc_bitwarden', 'The vault account changed or could not be verified. Close the import and sign in to the intended account.'),
  snapshot: t('nc_bitwarden', 'The personal vault could not be fully read. No further entries were sent. Refresh the vault and try again.'),
  storage: t('nc_bitwarden', 'Browser storage is unavailable. Import is blocked because interrupted writes could not be tracked safely.'),
  interrupted: t('nc_bitwarden', 'Check the earlier interrupted import before starting a new one.'),
  busy: t('nc_bitwarden', 'Another import is already running. Wait for it to finish.'),
  session: t('nc_bitwarden', 'The session expired. Import stopped. Close this dialog and sign in again before selecting the file again.'),
  rejected: t('nc_bitwarden', 'The server rejected the request. Check permissions and try again only after reviewing the result.'),
  unknown: t('nc_bitwarden', 'The server may have saved the last entry, but no reliable confirmation was received. Import stopped without retrying. Refresh and check the vault before another import.'),
  cancelled: t('nc_bitwarden', 'Import stopped at your request. Entries already saved remain in the personal vault.'),
  columns: t('nc_bitwarden', 'Unexpected number of columns'),
  password: t('nc_bitwarden', 'No password in this record'),
  uri: t('nc_bitwarden', 'Missing or unsupported website address'),
  changed: t('nc_bitwarden', 'Existing login with a different password'),
  trash: t('nc_bitwarden', 'Matching login in the trash'),
}

function snapshotReader() {
  return personalSnapshotReader({
    sync: () => props.api.sync({ timeout: 30000 }),
    getBinding: () => ({ userKey: props.userKey, accountId: props.accountId }),
  })
}

function showError(exception) {
  // Never display/log raw parser errors, provider responses or Axios request objects.
  error.value = messages[exception?.code] || messages.snapshot
}

function updateInterrupted() {
  try {
    interrupted.value = hasInterruptedChromeImport(storage, props.accountId)
  } catch (exception) {
    interrupted.value = true
    showError(exception)
  }
}

async function readFile(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file || busy.value || interrupted.value) return
  const current = ++generation
  selectedName.value = file.name
  plan?.dispose()
  plan = null
  result.value = null
  error.value = ''
  reading.value = true
  const accountId = props.accountId
  const userKey = props.userKey
  const getSnapshot = snapshotReader()
  try {
    const parsed = await readChromeCsvFile(file)
    const prepared = await prepareChromeImport({
      parsed,
      userKey,
      accountId,
      getSnapshot,
      createCipher: payload => {
        if (props.accountId !== accountId || props.userKey !== userKey) throw new ChromeImportError('account')
        return props.api.createCipher(payload, { timeout: 30000 })
      },
      storage,
    })
    if (generation !== current) { prepared.dispose(); return }
    plan = prepared
    result.value = plan.view()
  } catch (exception) {
    if (generation === current) showError(exception)
  } finally {
    if (generation === current) reading.value = false
    updateInterrupted()
  }
}

async function start() {
  if (busy.value || interrupted.value || !plan || result.value?.finished || !result.value?.counts.ready) return
  working.value = true
  error.value = ''
  try {
    await plan.run(view => { result.value = view })
  } catch (exception) {
    showError(exception)
  } finally {
    working.value = false
    updateInterrupted()
    if (result.value?.counts.imported) emit('imported')
  }
}

function stop() { plan?.cancel() }

function close() {
  if (working.value) return
  generation++
  plan?.dispose()
  plan = null
  result.value = null
  emit('close')
}

async function acknowledge() {
  if (!reviewed.value || busy.value) return
  reading.value = true
  error.value = ''
  try {
    await acknowledgeChromeImport({ storage, accountId: props.accountId, getSnapshot: snapshotReader() })
    reviewed.value = false
    updateInterrupted()
  } catch (exception) {
    showError(exception)
  } finally {
    reading.value = false
  }
}

function beforeUnload(event) {
  if (working.value) { event.preventDefault(); event.returnValue = '' }
}
onMounted(() => {
  updateInterrupted()
  window.addEventListener('beforeunload', beforeUnload)
})
onBeforeUnmount(() => {
  generation++
  plan?.dispose()
  window.removeEventListener('beforeunload', beforeUnload)
})
</script>

<style scoped>
.bw-chrome-import { padding: 1rem; min-width: 0; }
.bw-chrome-import p { margin-block: .75rem; }
.bw-chrome-import__file, .bw-chrome-import__review { display: flex; flex-wrap: wrap; align-items: center; gap: .75rem; margin-block: 1rem; }
.bw-chrome-import__file input { max-width: 100%; }
.bw-chrome-import__counts { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: .25rem 1rem; }
.bw-chrome-import__counts dd { margin: 0; font-weight: bold; }
.bw-chrome-import__table { overflow-x: auto; }
.bw-chrome-import table { width: 100%; min-width: 640px; border-collapse: collapse; }
.bw-chrome-import th { white-space: nowrap; }
.bw-chrome-import th, .bw-chrome-import td { padding: .5rem; text-align: left; border-bottom: 1px solid var(--color-border); overflow-wrap: anywhere; }
.bw-chrome-import caption { text-align: left; margin-block: .75rem; }
</style>
