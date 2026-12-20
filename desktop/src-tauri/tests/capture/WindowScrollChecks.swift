import AppKit
import ScreenCaptureKit

@available(macOS 12.3, *)
@MainActor
func checkWindowScrolling(directory: URL, fixture: URL?) async throws {
  guard CGPreflightScreenCaptureAccess() else { return }
  let window = CaptureTestWindow()
  defer { window.window.close() }
  let source = testImage(960, 1890) { ctx in
    ctx.interpolationQuality = .high
    if let fixture, let bytes = try? Data(contentsOf: fixture), let note = CaptureImage.decode(bytes) {
      ctx.drawTopLeft(note, in: CGRect(x: 0, y: 0, width: 960, height: 1890))
    } else {
      // A deterministic standalone fixture for CI and clean checkouts.
      ctx.setFillColor(NSColor.white.cgColor)
      ctx.fill(CGRect(x: 0, y: 0, width: 960, height: 1890))
      for line in 0..<63 {
        ctx.setFillColor(CaptureColor((line * 5101 + 17) * 6803).color.cgColor)
        ctx.fill(CGRect(x: 14, y: line * 30, width: 120 + (line * 137) % 780, height: 15 + line % 7))
      }
    }
  }
  let filter = try await window.filter()
  let stitcher = ScrollStitcher()
  guard let view = window.window.contentView as? NSImageView else { fatalError("missing fixture view") }
  let step = 332, count = 5
  for part in 0..<count {
    let page = testImage(960, 640) { ctx in
      ctx.setFillColor(CaptureColor(0x19384e).color.cgColor)
      ctx.fill(CGRect(x: 0, y: 0, width: 960, height: 640))
      let band = source.cropping(to: CGRect(x: 0, y: step * part, width: 960, height: 560))!
      ctx.drawTopLeft(band, in: CGRect(x: 0, y: 44, width: 960, height: 560))
    }
    view.image = NSImage(cgImage: page, size: view.frame.size)
    window.window.displayIfNeeded()
    try await Task.sleep(nanoseconds: 135_000_000)
    let image = try await ScreenSource.capture(filter: filter, pixels: page.extent.size)
    let start = MovieClock.now
    let outcome = stitcher.add(image)
    let ms = (MovieClock.now - start) * 1000
    guard outcome == .added, stitcher.height == 640 + part * step else {
      throw CaptureFailure("第 \(part + 1) 段滚动窗口拼接错误 \(outcome) \(stitcher.height)")
    }
    print("scroll window ·", part + 1, stitcher.height, "px", ms, "ms")
  }
  let merged = stitcher.render()!
  try CaptureImage.png(merged)!.write(to: directory.appendingPathComponent("12-scroll.png"))
  let panel = CapturePanel(frame: .zero, level: .popUpMenu)
  defer { panel.close() }
  let frame = window.window.screen!.visibleFrame
  panel.host(ScrollPreview(image: merged, size: CGSize(width: 620, height: min(570, frame.height - 180)), close: {}),
             centeredOn: frame.center, in: frame)
  panel.makeKeyAndOrderFront(nil)
  try await pictureOfTestPanel(panel, directory, "13-scroll-preview")
  print("scroll · five actual window frames with sticky bars and original resolution preview passed")
}
