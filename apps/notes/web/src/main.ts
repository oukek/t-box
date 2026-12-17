import { connectAppClient } from '@t-box/app-web-sdk'
import { createApp } from 'vue'
import App from './App.vue'
import './style.css'

connectAppClient({})
  .then(({ client, ready, context }) => {
    createApp(App, { client, subject: context.subject, params: context.params }).mount('#app')
    ready({ appNavigation: true, persistentNavigation: true })
    window.addEventListener('pagehide', () => client.dispose(), { once: true })
  })
  .catch((e) => {
    document.querySelector('#app')!.textContent = e.message || '无法连接方舟'
  })
