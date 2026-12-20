import { connectAppClient } from '@t-box/app-web-sdk'
import { createApp } from 'vue'
import App from './App.vue'
import './style.css'

void connectAppClient({})
  .then(({ client, context, ready }) => {
    const app = createApp(App, { client, context })
    const root = app.mount('#app') as unknown as { finish: () => Promise<boolean> }
    ready({ appNavigation: true, persistentNavigation: true, beforeSystemUpdate: root.finish })
    window.addEventListener(
      'pagehide',
      () => {
        app.unmount()
        client.dispose()
      },
      { once: true },
    )
  })
  .catch(() => {
    document.getElementById('app')!.textContent = '无法连接方舟，请从应用窗口重新打开画板'
  })
