export async function preparePhoto(file: File) {
  const url = URL.createObjectURL(file)
  try {
    const im = new Image()
    im.src = url
    await im.decode()
    const ratio = Math.min(1, 1280 / Math.max(im.width, im.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(im.width * ratio))
    canvas.height = Math.max(1, Math.round(im.height * ratio))
    const context = canvas.getContext('2d')!
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(im, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', 0.72)
  } finally {
    URL.revokeObjectURL(url)
  }
}
