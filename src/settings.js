import { createApp } from 'vue'
import './l10n.js'
import Settings from './components/Settings.vue'

const app = createApp(Settings)
app.mount('#nc-bitwarden-settings')
