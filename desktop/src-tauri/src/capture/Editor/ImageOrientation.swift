import CoreGraphics
import Foundation

/// A lossless set of 90° transforms. The preview and exported pixels use the same orientation.
struct ImageOrientation: Equatable {
  private(set) var turns = 0
  private(set) var mirrored = false
  mutating func rotate() { turns = (turns + 1) % 4 }
  mutating func flip(vertical: Bool) {
    turns = ((vertical ? 2 : 0) - turns + 4) % 4
    mirrored.toggle()
  }
  func render(_ image: CGImage) -> CGImage? {
    if self == Self() { return image }
    let swap = turns % 2 == 1
    guard let ctx = CaptureImage.context(swap ? image.height : image.width, swap ? image.width : image.height) else { return nil }
    ctx.interpolationQuality = .none
    ctx.translateBy(x: CGFloat(ctx.width) / 2, y: CGFloat(ctx.height) / 2)
    ctx.rotate(by: -.pi / 2 * CGFloat(turns))
    if mirrored { ctx.scaleBy(x: -1, y: 1) }
    ctx.draw(image, in: image.extent.offsetBy(dx: -image.extent.midX, dy: -image.extent.midY))
    return ctx.makeImage()
  }
}
