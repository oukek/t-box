import AppKit
import SwiftUI

@available(macOS 12, *)
@MainActor
final class PinnedCapture: CapturePanel {
  let id = UUID()
  let image: CGImage
  var copyImage: ((Data) -> Bool)?
  private var original: CGSize
  private let status: PinStatus
  private var expanded: CGSize?
  private var orientation = ImageOrientation()
  private var messageID = 0
  var collapsed: Bool { expanded != nil }

  init(image: CGImage, frame: CGRect) {
    self.image = image
    original = frame.size
    status = PinStatus(image: image)
    let safe = NSScreen.screens.first { $0.frame.contains(frame.center) }?.visibleFrame ?? NSScreen.main?.visibleFrame ?? frame
    let size = Self.size(frame.size, factor: 1, screen: safe)
    super.init(frame: CGRect(origin: frame.origin, size: size).placed(in: safe), level: .floating)
    hasShadow = true
    isMovableByWindowBackground = true
    title = "方舟贴图"
    contentView = NSHostingView(rootView: PinView(status: status, action: { [weak self] action in self?.act(action) }))
    onKey = { [weak self] event in
      switch event.keyCode {
      case 53: self?.dismiss?()
      case 8 where event.modifierFlags.contains(.command): self?.act(.copy)
      case 24: self?.act(.larger)
      case 27: self?.act(.smaller)
      case 15: self?.act(.rotate)
      case 3: self?.act(event.modifierFlags.contains(.shift) ? .flipY : .flipX)
      case 49: self?.act(.collapse)
      default: return false
      }
      return true
    }
  }

  private static func size(_ size: CGSize, factor: CGFloat, screen: CGRect) -> CGSize {
    let minimum = max(110 / size.width, 52 / size.height)
    let scale = min(screen.width / size.width, screen.height / size.height, max(minimum, factor))
    return CGSize(width: max(110, size.width * scale), height: max(52, size.height * scale))
  }

  override func sendEvent(_ event: NSEvent) {
    if event.type == .scrollWheel, abs(event.scrollingDeltaY) > 0.05 {
      let delta = event.hasPreciseScrollingDeltas ? event.scrollingDeltaY * 0.008 : event.scrollingDeltaY * 0.09
      zoom(min(1.25, max(0.78, 1 + delta)))
    } else if event.type == .magnify { zoom(max(0.5, 1 + event.magnification)) }
    else { super.sendEvent(event) }
  }

  private func resize(_ size: CGSize) {
    guard let safe = screen?.visibleFrame ?? NSScreen.main?.visibleFrame else { return }
    let next = CGRect(x: frame.midX - size.width / 2, y: frame.midY - size.height / 2, width: size.width, height: size.height)
    setFrame(next.placed(in: safe), display: true)
  }

  private func zoom(_ factor: CGFloat) {
    guard !collapsed, let safe = screen?.visibleFrame else { return }
    let scale = max(0.06, min(8, frame.width / original.width * factor))
    resize(Self.size(original, factor: scale, screen: safe))
  }

  private func flash(_ message: String, delay: Double = 1.6) {
    messageID &+= 1
    let ticket = messageID
    status.message = message
    DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
      if self?.messageID == ticket { self?.status.message = "" }
    }
  }

  func setPassThrough(_ value: Bool) {
    ignoresMouseEvents = value
    status.passThrough = value
    flash(value ? "搜索「贴图穿透」恢复" : "已恢复交互", delay: 3)
  }

  func act(_ action: PinAction) {
    switch action {
    case .larger: zoom(1.18)
    case .smaller: zoom(1 / 1.18)
    case .collapse:
      if let expanded { self.expanded = nil; resize(expanded) }
      else { expanded = frame.size; resize(CGSize(width: 112, height: 66)) }
      status.collapsed = collapsed
    case .passThrough: setPassThrough(true)
    case .hide: orderOut(nil)
    case .opacity: status.opacity = status.opacity > 0.9 ? 0.68 : status.opacity > 0.5 ? 0.38 : 1
    case .close: dismiss?()
    case .rotate, .flipX, .flipY, .copy:
      guard !status.busy else { return }
      status.busy = true
      var next = orientation
      if action == .rotate { next.rotate() }
      if action == .flipX || action == .flipY { next.flip(vertical: action == .flipY) }
      let source = image, operation = next
      Task { [weak self] in
        let output = await Task.detached(priority: .userInitiated) { operation.render(source) }.value
        guard let self else { return }
        self.status.busy = false
        guard let output else { self.flash("处理失败"); return }
        if action == .copy {
          self.status.busy = true
          let data = await Task.detached(priority: .userInitiated) { CaptureImage.png(output) }.value
          self.status.busy = false
          guard self.isVisible else { return }
          self.flash(data.flatMap { self.copyImage?($0) } == true ? "已复制" : "复制失败，请重试")
        } else {
          self.orientation = operation
          self.status.image = NSImage(cgImage: output, size: output.extent.size)
          if action == .rotate {
            self.original = CGSize(width: self.original.height, height: self.original.width)
            let frame = self.expanded ?? self.frame.size
            let nextSize = CGSize(width: max(110, frame.height), height: max(52, frame.width))
            if self.collapsed { self.expanded = nextSize } else { self.resize(nextSize) }
          }
        }
      }
    }
  }
}

enum PinAction { case larger, smaller, opacity, copy, close, collapse, rotate, flipX, flipY, passThrough, hide }

private final class PinStatus: ObservableObject {
  @Published var opacity = 1.0
  @Published var busy = false
  @Published var collapsed = false
  @Published var passThrough = false
  @Published var message = ""
  @Published var image: NSImage
  init(image: CGImage) { self.image = NSImage(cgImage: image, size: image.extent.size) }
}

@available(macOS 12, *)
private struct PinView: View {
  @ObservedObject var status: PinStatus
  let action: (PinAction) -> Void
  @State private var hover = false
  @State private var more = false
  @State private var page = 0
  private var options: [(String, String, PinAction)] {
    [("顺时针旋转  R", "rotate.right", .rotate), ("水平翻转  F", "arrow.left.and.right", .flipX),
     ("垂直翻转  ⇧F", "arrow.up.and.down", .flipY), ("鼠标穿透 · 搜索「贴图穿透」恢复", "cursorarrow.rays", .passThrough),
     ("临时隐藏 · 搜索「显示贴图」恢复", "eye.slash", .hide), ("切换透明度", "circle.lefthalf.filled", .opacity),
     ("缩小", "minus", .smaller), ("放大", "plus", .larger)]
  }
  var body: some View {
    GeometryReader { geo in
      ZStack(alignment: .topTrailing) {
        Image(nsImage: status.image).resizable().scaledToFit().opacity(status.opacity)
          .frame(width: geo.size.width, height: geo.size.height)
          .background(Color.black.opacity(0.24 * status.opacity))
          .overlay(PinDragArea { action(.collapse) })
        if hover && !status.passThrough {
          controls(geo.size.width).padding(4)
        }
        if !status.message.isEmpty {
          Text(status.message).font(.caption).foregroundColor(.white).padding(6).background(Color.black.opacity(0.84))
            .cornerRadius(7).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom).allowsHitTesting(false)
        }
      }.onHover { hover = $0; if !$0 { more = false; page = 0 } }
    }
  }

  private func controls(_ width: CGFloat) -> some View {
    let perPage = max(1, Int((width - 72) / 27))
    let start = page * perPage < options.count ? page * perPage : 0
    return CaptureCard(padding: 4) {
      HStack(spacing: 0) {
        if more {
          CaptureIcon(title: "返回", symbol: "chevron.left", size: 26) { more = false; page = 0 }
          ForEach(start..<min(options.count, start + perPage), id: \.self) { i in
            CaptureIcon(title: options[i].0, symbol: options[i].1, size: 26) { action(options[i].2); more = false; page = 0 }
          }
          if perPage < options.count {
            CaptureIcon(title: "下一组", symbol: "chevron.right", size: 26) { page = (page + 1) % ((options.count + perPage - 1) / perPage) }
          }
        } else {
          if width > 195 {
            CaptureIcon(title: "切换透明度", symbol: "circle.lefthalf.filled", size: 26) { action(.opacity) }
            CaptureIcon(title: "顺时针旋转  R", symbol: "rotate.right", size: 26) { action(.rotate) }
            CaptureIcon(title: "双击收起或展开", symbol: "rectangle.compress.vertical", size: 26) { action(.collapse) }
          }
          CaptureIcon(title: "更多贴图操作", symbol: "ellipsis", size: 26) { more = true }
          CaptureIcon(title: "复制图片", symbol: "doc.on.doc", size: 26) { action(.copy) }.disabled(status.busy)
          CaptureIcon(title: "关闭贴图", symbol: "xmark", size: 26) { action(.close) }
        }
      }
    }
  }
}
