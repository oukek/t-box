import AppKit
import SwiftUI

/// Only paint the on-screen portion of a long original. A single oversized layer
/// would exceed GPU texture limits even when the compressed segments fit in RAM.
@available(macOS 12.3, *)
private final class ScrollImageView: NSView {
  let image: CGImage
  override var isFlipped: Bool { true }
  override var isOpaque: Bool { true }

  init(_ image: CGImage) {
    self.image = image
    super.init(frame: image.extent)
  }
  required init?(coder: NSCoder) { fatalError() }

  override func draw(_ dirtyRect: NSRect) {
    let area = dirtyRect.intersection(visibleRect).intersection(bounds)
    guard !area.isEmpty, let ctx = NSGraphicsContext.current?.cgContext else { return }
    ctx.setFillColor(CGColor(gray: 0.12, alpha: 1))
    ctx.fill(area)
    let factor = CGFloat(image.width) / bounds.width
    let sample = area.applying(CGAffineTransform(scaleX: factor, y: factor)).integral.intersection(image.extent)
    guard let part = image.cropping(to: sample) else { return }
    ctx.interpolationQuality = .high
    ctx.drawTopLeft(part, in: sample.applying(CGAffineTransform(scaleX: 1 / factor, y: 1 / factor)))
  }
}

@available(macOS 12.3, *)
private struct ScrollOriginal: NSViewRepresentable {
  let image: CGImage
  let size: CGSize
  let scale: CGFloat
  let factor: CGFloat

  func makeNSView(context: Context) -> NSScrollView {
    let view = NSScrollView(frame: CGRect(origin: .zero, size: size))
    view.hasVerticalScroller = true
    view.hasHorizontalScroller = true
    view.autohidesScrollers = true
    view.drawsBackground = false
    view.documentView = ScrollImageView(image)
    view.contentView.scroll(to: .zero)
    return view
  }

  func updateNSView(_ view: NSScrollView, context: Context) {
    guard let document = view.documentView else { return }
    let width = factor == 0 ? size.width - 16 : CGFloat(image.width) / scale * factor
    guard abs(document.frame.width - width) > 0.001 else { return }
    let ratio = width / document.frame.width
    let old = view.contentView.bounds.origin
    document.setFrameSize(CGSize(width: width, height: CGFloat(image.height) * width / CGFloat(image.width)))
    view.contentView.scroll(to: CGPoint(x: old.x * ratio, y: old.y * ratio))
    view.reflectScrolledClipView(view.contentView)
    document.needsDisplay = true
  }
}

@available(macOS 12.3, *)
struct ScrollPreview: View {
  let image: CGImage
  let size: CGSize
  let close: () -> Void
  @State private var factor: CGFloat = 0
  @Environment(\.displayScale) private var scale

  var body: some View {
    CaptureCard {
      VStack(spacing: 12) {
        HStack(spacing: 12) {
          Label("长图预览", systemImage: "rectangle.portrait").font(.headline)
            .frame(maxWidth: .infinity, alignment: .leading).overlay(CaptureDragArea())
          CaptureChoices(options: [CGFloat(0), 1, 2], current: factor, title: {
            $0 == 0 ? "适宽" : $0 == 1 ? "100%" : "200%"
          }, choose: { factor = $0 }).frame(width: 174)
          CaptureIcon(title: "返回拼接", symbol: "xmark", size: 24, run: close)
        }
        ScrollOriginal(image: image, size: size, scale: scale, factor: factor)
          .frame(width: size.width, height: size.height).background(.black.opacity(0.2)).cornerRadius(9)
        HStack {
          Text("\(image.width) × \(image.height) px  ·  已暂停采集").font(.caption).foregroundColor(CaptureTheme.subtle)
          Spacer()
          Button("返回拼接", action: close).buttonStyle(CaptureButtonStyle(accent: CaptureTheme.mint))
        }
      }.frame(width: size.width)
    }
  }
}
