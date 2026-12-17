import { connectAppClient } from '@t-box/app-web-sdk'
import { createApp } from 'vue'
import App from './Projects.vue'
import './style.css'

connectAppClient({})
  .then((connection) => {
    // iOS 原生端固定关闭 AI，不能由后台配置或页面状态开启。
    const page = createApp(App, { client: connection.client, initialTask: connection.context.params.taskId, showCreative: connection.context.platform !== 'ios' }).mount('#app') as InstanceType<typeof App>
    connection.ready({ appNavigation: true, persistentNavigation: true, beforeSystemUpdate: () => page.beforeSystemUpdate() })
    window.addEventListener('pagehide', () => connection.client.dispose(), {
      once: true,
    })
  })
  .catch((error) => {
    document.getElementById('app')!.textContent =
      error instanceof Error ? error.message : '应用连接失败'
  })
