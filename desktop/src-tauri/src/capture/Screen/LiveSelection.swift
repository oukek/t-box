import AppKit
import ScreenCaptureKit

struct LiveSelection {
  let display: CaptureDisplay
  let pixels: CGRect
  let points: CGRect
  let frame: CGRect
  let masks: [CGRect]
  let target: WindowTarget?

  @available(macOS 12, *)
  @MainActor
  init(_ editor: CaptureEditor) {
    let doc = editor.doc
    display = editor.display
    pixels = doc.selection
    points = doc.geometry.viewRect(doc.selection)
    frame = doc.geometry.globalRect(doc.selection)
    masks = doc.privacy.map {
      let box = $0.bounds.expanded(1).integral.intersection(doc.selection)
      return box.offsetBy(dx: -doc.selection.minX, dy: -doc.selection.minY)
    }
    target = doc.state.window
  }

  func unchanged() -> Bool { target?.unchanged ?? true }

  var controlPoint: CGPoint {
    let area = display.visibleFrame
    if frame.minY - 72 > area.minY { return CGPoint(x: frame.midX, y: frame.minY - 42) }
    if frame.maxY + 72 < area.maxY { return CGPoint(x: frame.midX, y: frame.maxY + 42) }
    return CGPoint(x: area.midX, y: area.minY + 46)
  }

  var sidePoint: CGPoint {
    let safe = display.visibleFrame
    let right = frame.maxX + 184
    return CGPoint(x: right + 164 < safe.maxX ? right : frame.minX - 348 > safe.minX ? frame.minX - 184 : safe.maxX - 178, y: frame.midY)
  }

  @available(macOS 12, *)
  @MainActor
  func border(recording: Bool) -> CapturePanel {
    let panel = CapturePanel(frame: frame.expanded(2), interactive: false, level: .statusBar)
    let view = NSView(frame: CGRect(origin: .zero, size: panel.frame.size))
    view.wantsLayer = true
    view.layer?.borderWidth = 2
    view.layer?.borderColor = recording ? NSColor.systemRed.cgColor : CaptureTheme.teal.cgColor
    for mask in masks {
      let ratioX = frame.width / pixels.width, ratioY = frame.height / pixels.height
      let cover = CALayer()
      cover.frame = CGRect(x: mask.minX * ratioX + 2, y: frame.height - mask.maxY * ratioY + 2,
                           width: mask.width * ratioX, height: mask.height * ratioY)
      cover.backgroundColor = CaptureHUD.ink.withAlphaComponent(1).cgColor
      view.layer?.addSublayer(cover)
    }
    panel.contentView = view
    return panel
  }

  @available(macOS 12.3, *)
  func filter(excluding: Set<CGWindowID>, controls: CGWindowID) async throws -> SCContentFilter {
    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
    guard unchanged() else { throw CaptureFailure("目标窗口已移动或关闭，请重新框选") }
    guard controls != 0, excluding.contains(controls), content.windows.contains(where: { $0.windowID == controls }) else {
      throw CaptureFailure("无法从画面排除控制条，请重新开始采集。")
    }
    return try ScreenSource.filter(display.id, content: content, excluding: excluding)
  }
}
