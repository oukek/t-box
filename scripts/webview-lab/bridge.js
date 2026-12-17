/* global context */
// Lab-only adapter. A port on the application side exercises the actual web SDK.
const calc = context.appId === 'calculator'
const channel = new MessageChannel()
const port = channel.port1
const send = (message) => window.webkit.messageHandlers.lab.postMessage(message)
port.onmessage = ({ data }) => {
  if (data.type === 'request' || data.type === 'ready') {
    send(data)
  }
}
window.reply = (data) => port.postMessage(data)
window.addEventListener('load', () => {
  window.dispatchEvent(new MessageEvent('message', {
    source: window,
    origin: 'https://lab.invalid',
    ports: [channel.port2],
    data: { type: 'tbox.connect', protocol: 1, nonce: 'lab', context },
  }))
})
window.run = (cmd) => {
  const input = document.querySelector(calc ? 'textarea' : '[aria-label="待换算数值"]')
  if (cmd === 'edit' || cmd === 'touch') {
    input.value = cmd === 'touch' ? '927' : calc ? '147+53' : '3.1400'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    if (cmd === 'edit') {
      document.querySelector(calc ? '.calc-mobile-selector button' : 'button[aria-label^="原单位"]').click()
    }
  }
  if (cmd === 'loop') {
    send({ type: 'spinning' })
    // The external runner terminates this test renderer. Bound execution if it disconnects.
    const stop = Date.now() + 12000
    while (Date.now() < stop) {
      Math.sqrt(Date.now())
    }
  }
  return [input?.value ?? document.body.textContent.slice(0, 80), document.querySelectorAll('dialog[open]').length, innerWidth]
}
