const params = new URLSearchParams(location.hash.slice(1))
history.replaceState(null, '', location.pathname)
const state = params.get('state')
if (state && /^web\.[a-f0-9]{64}$/.test(state)) {
  const channel = new BroadcastChannel('ark-apple-' + state)
  channel.postMessage({ state, code: params.get('code'), cancelled: params.get('cancelled') === 'true' })
  channel.close()
  window.close()
}
