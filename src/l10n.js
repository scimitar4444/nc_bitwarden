import { getLanguage, register } from '@nextcloud/l10n'
import german from '../l10n/de.json' with { type: 'json' }

export function registerBundledTranslations() {
  // Pilot updates can keep the app version while the external catalog remains
  // immutable in a WebView cache. Register this build's catalog before mounting.
  if (/^de(?:[-_]|$)/i.test(getLanguage() ?? '')) {
    register('nc_bitwarden', german.translations)
  }
}

registerBundledTranslations()
