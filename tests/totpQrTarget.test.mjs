import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import * as Vue from 'vue'
import { parse } from '@vue/compiler-sfc'
import { canCaptureTotp } from '../src/utils/totpQrTarget.js'
import { parseScannedTotp } from '../src/utils/scannedTotp.js'

const own = { id: 'own-item', organizationId: null, collectionIds: [], edit: true }
const form = { type: 1, organizationId: '', collectionIds: [] }
const uri = 'otpauth://totp/Example%3Asynthetic%40example.test?secret=JBSWY3DPEHPK3PXP&issuer=Example'

test('QR target is an own editable login, without restricting any other vault content', () => {
  for (const item of [null, { folderId: 'personal-folder' }, own, { Id: 'own-pascal', OrganizationId: null }]) {
    assert.equal(canCaptureTotp({ ...form, item }), true)
  }
  for (const item of [[], 'invalid', { id: 'ambiguous' }, { ...own, organizationId: 'org' },
    { ...own, OrganizationId: 'org' }, { ...own, collectionIds: ['org-collection'] },
    { ...own, decryptionFailed: true }, { ...own, edit: false }, { ...own, viewPassword: false }]) {
    assert.equal(canCaptureTotp({ ...form, item }), false)
  }
})

test('switching the current destination, item type or headless operation makes it ineligible', () => {
  for (const change of [{ organizationId: 'org' }, { collectionIds: ['collection'] },
    { type: 2 }, { headless: true }, { organizationId: null }, { collectionIds: null }]) {
    assert.equal(canCaptureTotp({ ...form, item: own, ...change }), false)
  }
  assert.equal(canCaptureTotp({ ...form, item: { ...own, organizationId: 'org' } }), false,
    'Changing a shared item destination to personal must not make it a scanner target')
})

const descriptor = parse(readFileSync(new URL('../src/components/ItemForm.vue', import.meta.url), 'utf8')).descriptor
function targetFixture({ native = true, item = own, expired = false } = {}) {
  const props = Vue.reactive({ totpScannerEnabled: native, sessionExpired: expired, item, headless: false })
  const draft = Vue.reactive({ ...form, folderId: '', totp: 'previous-manual-value', name: 'synthetic title', password: 'synthetic password' })
  const saving = Vue.ref(false); const error = Vue.ref('')
  const script = descriptor.scriptSetup.content
  const start = script.indexOf('const qrCaptureEligible = computed(')
  const source = script.slice(start, script.indexOf('\nconst canSave = computed(', start))
  const functions = Function('computed', 'props', 'form', 'selectedType', 'canCaptureTotp', 'parseScannedTotp', 'saving', 'error', 't',
    `${source};return {qrCaptureEligible,qrCaptureContextKey,acceptScannedTotp};`)(Vue.computed, props, draft, Vue.ref(1), canCaptureTotp,
    parseScannedTotp, saving, error, (_, value) => value)
  return { props, draft, saving, error, ...functions }
}

test('actual ItemForm accepts canonical QR data only into its own active draft, never via an API write', () => {
  const f = targetFixture()
  assert.equal(f.qrCaptureEligible.value, true)
  const before = structuredClone(Vue.toRaw(f.draft))
  f.acceptScannedTotp(uri)
  assert.deepEqual({ ...f.draft }, { ...before, totp: parseScannedTotp(uri).uri })
  assert.equal(f.props.item.organizationId, null)
  assert.equal(f.draft.organizationId, '')
})

test('browser, organization and expired/saving forms reject QR adoption while keeping existing values', () => {
  for (const f of [targetFixture({ native: false }), targetFixture({ item: { ...own, organizationId: 'org' } }),
    targetFixture({ expired: true })]) {
    f.acceptScannedTotp(uri)
    assert.equal(f.draft.totp, 'previous-manual-value')
  }
  const f = targetFixture(); f.saving.value = true; f.acceptScannedTotp(uri)
  assert.equal(f.draft.totp, 'previous-manual-value')
  f.saving.value = false; f.draft.organizationId = 'org'; f.acceptScannedTotp(uri)
  assert.equal(f.draft.totp, 'previous-manual-value')
})

test('invalid QR event leaves the manual value intact and returns a fixed error without source data', () => {
  const f = targetFixture(); f.acceptScannedTotp('https://foreign.test/?secret=private-input')
  assert.equal(f.draft.totp, 'previous-manual-value')
  assert.equal(f.error.value, 'This QR code is not a supported TOTP setup code.')
})

test('actual form context includes item identity and every destination, including personal folders', () => {
  const f = targetFixture(); const initial = f.qrCaptureContextKey.value
  f.draft.folderId = 'another-personal-folder'
  assert.notEqual(f.qrCaptureContextKey.value, initial)
  f.draft.folderId = ''; assert.equal(f.qrCaptureContextKey.value, initial)
  f.props.item = { ...own, id: 'another-own-item' }
  assert.notEqual(f.qrCaptureContextKey.value, initial)
  assert.equal((descriptor.template.content.match(/:context-key="qrCaptureContextKey"/gu) || []).length, 2)
})
