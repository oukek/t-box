import AppKit
import Vision

@MainActor
func checkRecognitionReuse() async {
  let reader = ScreenRecognition()
  let canvas = CaptureImage.context(940, 200)!
  canvas.setFillColor(NSColor.white.cgColor)
  canvas.fill(CGRect(x: 0, y: 0, width: 940, height: 200))
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(cgContext: canvas, flipped: false)
  ("方舟截图文字识别 Ark 2026" as NSString).draw(
    at: .init(x: 20, y: 72),
    withAttributes: [.font: NSFont.systemFont(ofSize: 48), .foregroundColor: NSColor.black])
  NSGraphicsContext.restoreGraphicsState()
  let image = canvas.makeImage()!
  let doc = CaptureDocument(image, screen: image.extent)
  doc.selectArea(image.extent)
  func text() async -> String {
    await withCheckedContinuation { reply in
      reader.start(image: image, state: doc.state, qr: false) { result in
        guard case .text(let value) = result else { fatalError("OCR failed") }
        reply.resume(returning: value)
      }
    }
  }
  reader.prime(image: image, state: doc.state)
  let first = await text()
  precondition(first.contains("2026"))
  reader.cancel()
  let repeatText = await text()
  precondition(first == repeatText && !reader.page.rows.isEmpty)
  doc.use(.cover)
  _ = EditingGesture(at: CGPoint(x: 5, y: 5), document: doc, pan: false)
    .finish(at: CGPoint(x: 920, y: 190), shift: false)
  let masked = await text()
  precondition(masked.isEmpty)
  doc.undo()
  let restored = await text()
  precondition(restored == first)
  print("✓ OCR prefetch, exact cache, redaction invalidation and undo")
}
