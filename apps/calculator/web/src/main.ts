import { connectAppClient } from '@t-box/app-web-sdk'
import { parseCalculatorParams } from '@t-box/calculator-contracts'
import ApplicationHeader from '@t-box/ui-kit/ApplicationHeader.vue'
import { createApp, h } from 'vue'
import CalculatorPage from './CalculatorPage.vue'
import { ErrorCode } from './error-codes.js'
import { restoreHistory } from './history'
import { bindAutomation, bindHistory, runtime } from './runtime'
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
    runtime.expression = params.expression
    runtime.revision++
    return { filled: true }
  },
})
  .then(async (connection) => {
    runtime.subject = connection.context.subject
    bindAutomation(connection.client)
    bindHistory((records) =>
      connection.client.storage.set('calculator.history.v1', records),
    )
    const launch = { ...connection.context.params }
    if (launch.quickAction === 'calculate') {
      delete launch.quickAction
    }
    const params = parseCalculatorParams(launch)
    runtime.kind = params.kind || 'scientific'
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
    const historyRevision = runtime.historyRevision
    void connection.client.storage.get('calculator.history.v1').then((saved) => {
      restoreHistory(connection.context.subject, saved, historyRevision)
    }).catch(() => { /* Local backup and calculation remain usable. */ })
    window.addEventListener('pagehide', () => connection.client.dispose(), {
      once: true,
    })
  })
  .catch((e) => {
    node.textContent = e instanceof Error ? e.message : '计算器连接失败'
  })
