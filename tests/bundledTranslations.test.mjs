import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { register, setLanguage, t, unregister } from '@nextcloud/l10n'
import { registerBundledTranslations } from '../src/l10n.js'

test('a cached partial German catalog cannot leave phone setup in English', () => {
  setLanguage('de')
  unregister('nc_bitwarden')
  register('nc_bitwarden', { 'Connect this personal phone': 'Dieses persönliche Handy verbinden' })
  assert.equal(t('nc_bitwarden', 'Personal phone'), 'Personal phone')

  registerBundledTranslations()

  const source = readFileSync(new URL('../src/components/ZentralDeviceLink.vue', import.meta.url), 'utf8')
  const labels = [...source.matchAll(/t\('nc_bitwarden', '([^']+)'\)/g)].map(match => match[1])
  assert.ok(labels.length >= 10)
  for (const label of labels) {
    assert.notEqual(t('nc_bitwarden', label), label, label)
  }
  assert.equal(t('nc_bitwarden', 'Personal phone'), 'Persönliches Handy')
  assert.equal(t('nc_bitwarden', 'This phone is connected to your vault.'), 'Dieses Handy ist mit deinem Tresor verbunden.')
})

test('German regional language codes also receive the current catalog', () => {
  for (const language of ['de-DE', 'de_AT', 'de-CH']) {
    setLanguage(language)
    unregister('nc_bitwarden')
    registerBundledTranslations()
    assert.equal(t('nc_bitwarden', 'Personal phone'), 'Persönliches Handy')
  }
})

test('the bundled German catalog never replaces a different selected language', () => {
  for (const language of ['en', 'fr', 'tr']) {
    setLanguage(language)
    unregister('nc_bitwarden')
    register('nc_bitwarden', { 'Personal phone': 'Existing selected-language translation' })
    registerBundledTranslations()
    assert.equal(t('nc_bitwarden', 'Personal phone'), 'Existing selected-language translation')
  }
})
