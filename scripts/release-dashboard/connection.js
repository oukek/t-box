import { ref } from 'vue'

export const connected = ref(false)
const handlers = new Map()
const pending = new Map()
let socket
let stopped = false
let timer
let sequence = 0
let failures = 0
export function onEvent(type, handler) {
  if (!handlers.has(type)) {
    handlers.set(type, new Set())
  }
  handlers.get(type).add(handler)
  return () => handlers.get(type)?.delete(handler)
}
function emit(type, value) {
  for (const handler of handlers.get(type) || []) {
    handler(value)
  }
}
export function request(method, params = {}) {
  if (!connected.value) {
    return Promise.reject(new Error('工作台连接已断开，请等待重连后再操作'))
  }
  return new Promise((resolve, reject) => {
    const id = ++sequence
    const timeout = setTimeout(() => {
      pending.delete(id)
      reject(new Error('操作响应超时；请核对当前状态，操作不会自动重试'))
    }, 30000)
    pending.set(id, { resolve, reject, timeout })
    socket.send(JSON.stringify({ id, method, params }))
  })
}
function disconnected() {
  connected.value = false
  for (const task of pending.values()) {
    clearTimeout(task.timeout)
    task.reject(new Error('连接中断；请重连后核对结果，操作不会自动重试'))
  }
  pending.clear()
}
export async function connect() {
  if (stopped) {
    return
  }
  try {
    // One bootstrap per connection, never a state/log polling request.
    const response = await fetch('/session', { cache: 'no-store' })
    if (!response.ok) {
      throw new Error('无法连接工作台')
    }
    const { token } = await response.json()
    if (stopped) {
      return
    }
    socket = new WebSocket(new URL('/socket', location.href).href.replace(/^http/, 'ws'), token)
    socket.onopen = () => {
      failures = 0
      connected.value = true
      emit('connected')
    }
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data)
      if (message.id) {
        const task = pending.get(message.id)
        if (!task) {
          return
        }
        pending.delete(message.id)
        clearTimeout(task.timeout)
        if (message.error) {
          task.reject(new Error(message.error))
        } else {
          task.resolve(message.value)
        }
      } else {
        emit(message.type, message.value)
      }
    }
    socket.onerror = () => socket.close()
    socket.onclose = retry
  } catch {
    retry()
  }
}
function retry() {
  disconnected()
  if (!stopped) {
    timer = setTimeout(connect, Math.min(1000 * 2 ** failures++, 10000))
  }
}
export function disconnect() {
  stopped = true
  clearTimeout(timer)
  socket?.close()
  disconnected()
}
