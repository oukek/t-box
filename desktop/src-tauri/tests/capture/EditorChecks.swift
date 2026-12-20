import AppKit
import CoreImage
import Vision

func testImage(_ width: Int, _ height: Int, _ draw: (CGContext) -> Void) -> CGImage {
  let context = CaptureImage.context(width, height)!
  context.topLeft(CGFloat(height))
  draw(context)
  return context.makeImage()!
}

func checkEditor() {
  let image = testImage(800, 600) { ctx in
    ctx.setFillColor(NSColor.white.cgColor)
    ctx.fill(CGRect(x: 0, y: 0, width: 800, height: 600))
    ctx.setFillColor(CaptureColor(0x395382).color.cgColor)
    ctx.fill(CGRect(x: 100, y: 80, width: 160, height: 80))
  }
  let doc = CaptureDocument(image, screen: CGRect(x: -400, y: 300, width: 400, height: 300))
  let g = doc.geometry
  precondition(g.imagePoint(CGPoint(x: 121, y: 24)) == CGPoint(x: 242, y: 48))
  precondition(g.sample(CGPoint(x: 800, y: 600)) == CGPoint(x: 799, y: 599))
  let crop = CGRect(x: 51, y: 31, width: 600, height: 500)
  precondition(g.selection(CGRect(x: 51.1, y: 31.8, width: 599.1, height: 499)) == crop)
  precondition(g.globalRect(crop) == CGRect(x: -374.5, y: 334.5, width: 300, height: 250))
  for handle in ResizeHandle.allCases {
    let p = handle.point(in: crop)
    precondition(ResizeHandle.hit(p, in: crop, radius: 5) == handle)
    let trial = handle.resize(crop, to: CGPoint(x: 200, y: 223), limit: image.extent, proportional: true)
    precondition(abs(trial.width / trial.height - 1.2) < 0.0001)
  }
  let point = CGPoint(x: 150, y: 115)
  let scoped = CaptureDocument(image, screen: image.extent)
  let window = WindowTarget(id: 1, rect: crop, title: "TEST", bounds: crop, pid: getpid())
  scoped.selectArea(crop, window: window)
  scoped.use(.rectangle)
  _ = EditingGesture(at: point, document: scoped, pan: false).finish(at: CGPoint(x: 270, y: 250), shift: false)
  scoped.undo()
  scoped.nudge(CGPoint(x: 1, y: 1))
  precondition(scoped.state.window == window)
  scoped.selectArea(image.extent)
  precondition(scoped.state.window == nil)
  scoped.undo()
  precondition(scoped.state.window == window)
  let color = image.pixel(at: point)!
  precondition(color.formatted(.hex) == "#395382")
  precondition(color.formatted(.rgb) == "rgb(57, 83, 130)")
  precondition(color.formatted(.hsl) == "hsl(219, 39%, 37%)")
  precondition(color.formatted(.hsb) == "hsb(219°, 56%, 51%)")
  precondition(CaptureColor(0).formatted(.hsb) == "hsb(0°, 0%, 0%)")
  let gesture = EditingGesture(at: CGPoint(x: 651, y: 531), document: doc, pan: false)
  _ = gesture.finish(at: crop.origin, shift: false)
  precondition(doc.selection == crop)
  doc.use(.note)
  let note = EditingGesture(at: point, document: doc, pan: false)
  var tag = note.finish(at: CGPoint(x: 231, y: 202), shift: false)!
  tag.text = "测试\n方舟"
  doc.replace(tag)
  doc.commit()
  precondition(doc.marks.count == 1)
  doc.undo()
  precondition(doc.marks.isEmpty)
  doc.undo(redo: true)
  precondition(doc.marks[0].text == tag.text)
  doc.selectArea(CGRect(x: 300, y: 300, width: 50, height: 50))
  precondition(doc.marks.first == tag)
  doc.undo()
  let labeled = MarkupRenderer.flatten(image, state: doc.state)!
  precondition(labeled.width == 600 && labeled.height == 500)
  doc.undo()
  for tool in [CaptureTool.lens, .cover, .blur, .mosaic] {
    doc.use(tool)
    let mark = EditingGesture(at: CGPoint(x: 115, y: 90), document: doc, pan: false)
    _ = mark.finish(at: CGPoint(x: 185, y: 140), shift: false)
  }
  let safe = MarkupRenderer.flatten(image, state: doc.state)!
  let hidden = CaptureStyle.initial(.cover).color
  precondition(safe.pixel(at: point.minus(crop.origin)) == hidden)
  precondition(safe.pixel(at: doc.marks[0].label.minus(crop.origin)) == hidden)
  precondition(safe.pixel(at: CGPoint(x: 209 - 51, y: 115 - 31)) == color)
  let flat = CaptureImage.decode(CaptureImage.png(safe)!)!
  precondition(flat.extent == safe.extent && flat.pixel(at: point.minus(crop.origin)) == hidden)
  let ocr = PrivacyRenderer.render(image, crop: crop, marks: doc.marks, recognition: true)!
  precondition(ocr.pixel(at: point.minus(crop.origin))?.rgb == 0)
  print("editor · 8 handles, retina, reversed crop, color formats, undo, privacy, loupe and PNG passed")
}

func checkVision() {
  let url = "https://example.org/capture?a=1"
  for blocked in ["javascript:alert(1)", "file:///etc", "https://evil@real.invalid", "data:text/html,example"] {
    precondition(CaptureCode(value: blocked).webURL == nil)
  }
  precondition(CaptureCode(value: url).webURL?.host == "example.org")
  let input = CIFilter(name: "CIQRCodeGenerator", parameters: ["inputMessage": Data(url.utf8)])!.outputImage!
    .transformed(by: CGAffineTransform(scaleX: 9, y: 9))
  let code = CIContext().createCGImage(input, from: input.extent)!
  let image = testImage(880, 450) { ctx in
    ctx.setFillColor(NSColor.white.cgColor)
    ctx.fill(CGRect(x: 0, y: 0, width: 880, height: 450))
    ctx.drawTopLeft(code, in: code.extent.offsetBy(dx: 40, dy: 50))
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: true)
    ("ARK 2026" as NSString).draw(at: CGPoint(x: 430, y: 130), withAttributes: [.font: NSFont.systemFont(ofSize: 65), .foregroundColor: NSColor.black])
    NSGraphicsContext.restoreGraphicsState()
  }
  let doc = CaptureDocument(image, screen: image.extent)
  doc.selectArea(image.extent)
  guard case .codes(let codes) = ScreenRecognition.recognize(image: image, state: doc.state, request: VNDetectBarcodesRequest()),
        codes.map(\.value) == [url] else { fatalError("QR lookup failed") }
  doc.use(.mosaic)
  _ = EditingGesture(at: CGPoint(x: 170, y: 190), document: doc, pan: false).finish(at: CGPoint(x: 180, y: 200), shift: false)
  guard case .codes(let masked) = ScreenRecognition.recognize(image: image, state: doc.state, request: VNDetectBarcodesRequest()),
        masked.isEmpty else { fatalError("Redacted barcode was returned") }
  doc.selectArea(CGRect(x: 400, y: 90, width: 460, height: 200))
  guard case .text(let value) = ScreenRecognition.recognize(image: image, state: doc.state, request: VNRecognizeTextRequest()),
        value.contains("2026") else { fatalError("Vision text recognition failed") }
  print("vision · local text, valid QR, masked QR, blocked URL schemes passed")
}

func checkCaptureSettings() {
  let name = "cn.tboxos.tests.preferences." + UUID().uuidString
  let defaults = UserDefaults(suiteName: name)!
  defer { defaults.removePersistentDomain(forName: name) }
  let a = CaptureSettings(owner: "alpha", defaults: defaults)
  let b = CaptureSettings(owner: "beta", defaults: defaults)
  a.format = .hsl
  a.styles = [.pen: CaptureStyle.initial(.pen)]
  a.recording = MovieOptions(system: false, microphone: true, device: "do-not-persist", fps: 60, delay: 0)
  let reopened = CaptureSettings(owner: "alpha", defaults: defaults)
  precondition(reopened.format == .hsl && reopened.styles.count == 1 && reopened.recording.fps == 60)
  precondition(reopened.recording.delay == 0 && !reopened.recording.system)
  precondition(reopened.recording.device.isEmpty && !reopened.recording.microphone)
  precondition(b.format == .hex && b.styles.isEmpty && b.recording.fps == 30 && b.recording.delay == 3)
  a.remember = false
  a.remember = true
  precondition(reopened.styles.isEmpty)
  print("settings · account separation, recording defaults, no sticky microphone and style reset passed")
}
