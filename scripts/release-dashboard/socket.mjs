import { WebSocketServer } from 'ws'

/** Authenticated local RPC + server events. Mutations are never replayed on reconnect. */
export function createSocketServer(server, { origin, token, connect, request }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256000, perMessageDeflate: false })
  server.on('upgrade', (req, socket, head) => {
    if (req.url !== '/socket' || req.headers.origin !== origin() || 'http://' + req.headers.host !== origin() || req.headers['sec-websocket-protocol'] !== token) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws))
  })
  const peers = new Set()
  wss.on('connection', (ws) => {
    let alive = true
    let inFlight = 0
    const peer = {
      send(message) {
        if (ws.readyState !== ws.OPEN) {
          return
        }
        if (ws.bufferedAmount > 1024 * 1024) {
          ws.terminate()
          return
        }
        ws.send(JSON.stringify(message))
      },
      event(type, value) {
        peer.send({ type, value })
      },
    }
    peers.add(peer)
    ws.on('pong', () => {
      alive = true
    })
    const heartbeat = setInterval(() => {
      if (!alive) {
        return ws.terminate()
      }
      alive = false
      ws.ping()
    }, 30000)
    const cleanup = connect(peer)
    ws.on('error', () => {})
    ws.on('close', () => {
      clearInterval(heartbeat)
      peers.delete(peer)
      cleanup?.()
    })
    ws.on('message', async (raw, binary) => {
      let message
      try {
        message = JSON.parse(raw.toString())
        if (binary || !Number.isSafeInteger(message.id) || message.id < 1 || typeof message.method !== 'string' || inFlight >= 8) {
          throw new Error('请求格式无效或过于频繁')
        }
      } catch {
        ws.close(1008, 'Invalid request')
        return
      }
      inFlight++
      try {
        const value = await request(message.method, message.params || {}, peer)
        peer.send({ id: message.id, value })
      } catch (error) {
        peer.send({ id: message.id, error: error.message })
      } finally {
        inFlight--
      }
    })
  })
  return {
    peers,
    close() {
      for (const ws of wss.clients) {
        ws.terminate()
      }
      wss.close()
    },
  }
}
