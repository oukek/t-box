import { connectAppClient } from '@t-box/app-web-sdk'
import { parseCalculatorParams } from '@t-box/calculator-contracts'
import ApplicationHeader from '@t-box/ui-kit/ApplicationHeader.vue'
import { createApp, h } from 'vue'
import CalculatorPage from './CalculatorPage.vue'
import { ErrorCode } from './error-codes.js'
import { connectHistory } from './history'
import { bindAutomation, runtime } from './runtime'
import './base.css'

const node = document.getElementById('app')!
node.textContent = '正在连接计算器…'
connectAppClient({
  calculator_fill_expression(value) {
    const params = parseCalculatorParams(value)
    if (!params.expression) {
      throw ErrorCode.INTERNAL_EXPRESSION_REQUIRED()
    }
    runtime.kind = params.kind || 'scientific'
    runtime.ans = params.ans
    runtime.angle = params.angle
    runtime.expression = params.expression
    runtime.revision++
    return { filled: true }
  },
})
  .then(async (connection) => {
    runtime.subject = connection.context.subject
    bindAutomation(connection.client)
    const launch = { ...connection.context.params }
    if (launch.quickAction === 'calculate') {
      delete launch.quickAction
      if (typeof launch.quickInput === 'string') {
        launch.expression = launch.quickInput
        delete launch.quickInput
      }
    }
    const params = parseCalculatorParams(launch)
    runtime.kind = params.kind || 'scientific'
    runtime.ans = params.ans
    runtime.angle = params.angle
    runtime.expression = params.expression || ''
    const ownsNavigation = connection.context.supportsAppNavigation === true
    node.textContent = ''
    createApp({
      render: () =>
        h('main', { class: 'application-frame' }, [
          ...(ownsNavigation
            ? [
                h(ApplicationHeader, {
                  applicationRoot: true,
                  title: '计算器',
                  backLabel: 'OS',
                  onBack: () => connection.client.navigation.back(),
                }),
              ]
            : []),
          h(CalculatorPage, {
            client: connection.client,
            quick: connection.context.params.quickAction === 'calculate',
            windowState: connection.context.windowState,
            kind: runtime.kind,
            expression: runtime.expression || undefined,
            openRevision: runtime.revision,
          }),
        ]),
    }).mount(node)
    connection.ready({ resources: { releaseWhilePristine: !connection.context.windowState }, appNavigation: ownsNavigation })
    connectHistory(connection.client, connection.context.capabilities.includes('storage.prepend'))
    connection.client.runtime.onNavigate((value) => {
      const next = parseCalculatorParams(value)
      runtime.kind = next.kind || 'scientific'
      runtime.angle = next.angle
      runtime.ans = next.ans
      runtime.expression = next.expression || ''
      runtime.revision++
    })
    window.addEventListener('pagehide', () => connection.client.dispose(), {
      once: true,
    })
  })
  .catch((e) => {
    node.textContent = e instanceof Error ? e.message : '计算器连接失败'
  })
