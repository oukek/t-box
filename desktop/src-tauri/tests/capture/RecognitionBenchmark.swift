import AppKit
import Vision

/// Optional benchmark. No user screenshots, no network and no output files.
@MainActor func compareRecognition() async {

  let start = ProcessInfo.processInfo.systemUptime
  await withCheckedContinuation { c in
    ScreenRecognition.warmUp().notify(queue: .main) { c.resume() }
  }
  print("warmup ms", Int((ProcessInfo.processInfo.systemUptime - start) * 1000))

  for (cols, rows, width, height) in [(1, 3, 900, 180), (2, 32, 1300, 1200), (5, 48, 3000, 1800)] {
    let b = NSBitmapImageRep(
      bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height, bitsPerSample: 8,
      samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
      bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: b)
    NSColor.white.setFill()
    NSRect(x: 0, y: 0, width: width, height: height).fill()
    for i in 0..<rows {
      for c in 0..<cols {
        ("方舟截图识别 第\(i)行 订单\(12345+c) Ark" as NSString).draw(
          at: NSPoint(x: 10 + 600 * c, y: height - 36 * (i + 1)),
          withAttributes: [.font: NSFont.systemFont(ofSize: 25), .foregroundColor: NSColor.black])
      }
    }
    NSGraphicsContext.restoreGraphicsState()
    let image = b.cgImage!

    let state = CaptureDocument.State(selection: image.extent)
    for j in 0..<3 {
      var reference = ""
      for mode in ["reference", "direct", "hover"] {
        let reader = ScreenRecognition()
        let delay = mode == "hover" ? 150 : 0
        if mode == "reference" {
          let t = ProcessInfo.processInfo.systemUptime
          let result = await Task.detached(priority: .userInitiated) {
            ScreenRecognition.recognize(
              image: image, state: state, request: VNRecognizeTextRequest())
          }.value
          guard case .text(let text) = result else { fatalError() }
          print(cols, rows, j, mode, Int((ProcessInfo.processInfo.systemUptime - t) * 1000))
          reference = text
          continue
        }
        for run in 0..<2 {

          if run == 0 && delay > 0 {
            reader.prime(image: image, state: state)
            try? await Task.sleep(nanoseconds: 150_000_000)
          }

          let t = ProcessInfo.processInfo.systemUptime
          let output: String = await withCheckedContinuation { c in
            reader.start(image: image, state: state, qr: false) { result in
              if case .text(let text) = result { c.resume(returning: text) } else { fatalError() }
            }
          }
          print(
            cols, rows, j, run == 0 ? mode : "cached",
            Int((ProcessInfo.processInfo.systemUptime - t) * 1000),
            reader.page.rows.flatMap { $0 }.count)
          precondition(output == reference && !reference.isEmpty)
          reader.cancel()
        }
      }
    }
  }
}
