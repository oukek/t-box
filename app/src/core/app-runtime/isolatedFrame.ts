import { ErrorCode } from '../../error-codes'

export function isolatedDocument(bootstrap: string, hostOrigin: string, externalMedia: boolean) {
  const proof = crypto.randomUUID()
  const nonce = crypto.randomUUID()
  // Keep the existing artifact server's media exception, never its script origin.
  const media = externalMedia ? ' https:' : ''
  const policy = `default-src 'none'; script-src 'nonce-${nonce}' blob:; style-src 'unsafe-inline'; img-src data: blob:${media}; media-src blob:${media}; worker-src 'none'; connect-src blob:; font-src data: blob:; base-uri 'none'; form-action 'none'`
  const html = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width,initial-scale=1"><body><script nonce="${nonce}" data-host="${hostOrigin}" data-proof="${proof}">${bootstrap}</script></body>`
  return { proof, html }
}

export function mountIsolatedFrame(frame: HTMLIFrameElement, proof: string, entryUrl: string, bundle: Map<string, Blob>, signal: AbortSignal) {
  return new Promise<MessagePort>((resolve, reject) => {
    const { port1, port2 } = new MessageChannel()
    const stop = () => {
      port1.close()
      reject(ErrorCode.INTERNAL_APPLICATION_FRAME_UNVERIFIED())
    }
    signal.addEventListener('abort', stop, { once: true })
    let verified = false
    port1.onmessage = ({ data }) => {
      if (!verified && data === proof) {
        verified = true
        port1.postMessage({ entryUrl, bundle })
      } else if (verified && data === 'mounted') {
        port1.onmessage = null
        resolve(port1)
      } else {
        stop()
      }
    }
    // Opaque documents have no target origin. Only an empty challenge port is
    // sent here. Navigation replaces the listening document, never this port.
    frame.contentWindow!.postMessage('tbox.bootstrap', '*', [port2])
  })
}
