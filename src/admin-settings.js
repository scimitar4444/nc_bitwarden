import { createApp } from 'vue'
import './l10n.js'
import AdminSettings from './components/AdminSettings.vue'

const app = createApp(AdminSettings)

app.mount('#nc-bitwarden-admin-settings')
