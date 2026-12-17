export type TransferProgress = (loaded: number, total?: number) => void

/** XHR exposes upload progress as well as response bytes on WebKit and Chromium. */
export function transfer(url: string, init: RequestInit, signal: AbortSignal, progress: TransferProgress) {
  return new Promise<Response>((resolve, reject) => {
    signal.throwIfAborted()
    const xhr = new XMLHttpRequest()
    const abort = () => xhr.abort()
    xhr.open(init.method || 'GET', url)
    new Headers(init.headers).forEach((value, name) => xhr.setRequestHeader(name, value))
    const target = init.body ? xhr.upload : xhr
    target.onprogress = (event) => progress(event.loaded, event.lengthComputable ? event.total : undefined)
    xhr.onload = () => {
      if (xhr.status < 200 || xhr.status > 599) {
        reject(new TypeError('连接中断'))
        return
      }
      resolve(new Response([204, 205, 304].includes(xhr.status) ? null : xhr.responseText, { status: xhr.status }))
    }
    xhr.onabort = () => reject(signal.reason)
    xhr.onerror = () => reject(new TypeError('传输失败'))
    xhr.onloadend = () => signal.removeEventListener('abort', abort)
    signal.addEventListener('abort', abort, { once: true })
    xhr.send(init.body as Blob | undefined)
  })
}
