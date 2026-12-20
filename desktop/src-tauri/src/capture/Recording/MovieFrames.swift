import AVFoundation
import CoreImage

/// SCStream delivers the original crop in BGRA. Composite opaque redactions before
/// any sample reaches AVAssetWriter. An odd last row/column is padded, never stretched.
final class MovieFrames {
  let width: Int
  let height: Int
  let codedWidth: Int
  let codedHeight: Int
  private let privacy: [CGRect]
  private let context = CIContext(options: [.cacheIntermediates: false])
  private let color = CGColorSpace(name: CGColorSpace.itur_709)!
  private let inputColor = CGColorSpace(name: CGColorSpace.sRGB)!

  init(size: CGSize, masks: [CGRect]) throws {
    width = Int(size.width)
    height = Int(size.height)
    guard width >= 32, height >= 32, width <= 16_384, height <= 16_384, width * height <= 34_000_000 else {
      throw CaptureFailure("录制区域过小或超出编码范围，请重新框选。")
    }
    codedWidth = width + width % 2
    codedHeight = height + height % 2
    let source = CGRect(origin: .zero, size: size)
    privacy = masks.map { $0.integral.intersection(source) }.filter { !$0.isEmpty }
  }

  var attributes: [String: Any] {
    [
      kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
      kCVPixelBufferWidthKey as String: codedWidth, kCVPixelBufferHeightKey as String: codedHeight,
      kCVPixelBufferIOSurfacePropertiesKey as String: [:] as [String: Any],
      kCVPixelBufferMetalCompatibilityKey as String: true,
    ]
  }

  func image(_ source: CVPixelBuffer) throws -> CIImage {
    guard CVPixelBufferGetWidth(source) == width, CVPixelBufferGetHeight(source) == height else {
      throw CaptureFailure("采集分辨率已变化，录屏自动停止。")
    }
    let input = CIImage(cvPixelBuffer: source, options: [.colorSpace: inputColor])
    return input
  }

  func render(_ source: CIImage, pool: CVPixelBufferPool) throws -> CVPixelBuffer {
    guard source.extent.size == CGSize(width: width, height: height) else {
      throw CaptureFailure("录屏像素尺寸不匹配，请重新选择范围。")
    }
    var output: CVPixelBuffer?
    guard CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, pool, &output) == kCVReturnSuccess,
          let output else { throw CaptureFailure("可用内存不足，已停止录屏。") }
    let target = CGRect(x: 0, y: 0, width: codedWidth, height: codedHeight)
    let black = CIImage(color: CIColor(red: 0, green: 0, blue: 0))
    var image = source.transformed(by: .init(translationX: -source.extent.minX, y: CGFloat(codedHeight) - source.extent.maxY))
    if width != codedWidth || height != codedHeight {
      image = image.composited(over: black.cropped(to: target))
    }
    for mask in privacy {
      let rect = CGRect(x: mask.minX, y: CGFloat(codedHeight) - mask.maxY, width: mask.width, height: mask.height)
      image = black.cropped(to: rect).composited(over: image)
    }
    CVBufferSetAttachment(output, kCVImageBufferYCbCrMatrixKey, kCVImageBufferYCbCrMatrix_ITU_R_709_2, .shouldPropagate)
    CVBufferSetAttachment(output, kCVImageBufferColorPrimariesKey, kCVImageBufferColorPrimaries_ITU_R_709_2, .shouldPropagate)
    CVBufferSetAttachment(output, kCVImageBufferTransferFunctionKey, kCVImageBufferTransferFunction_ITU_R_709_2, .shouldPropagate)
    context.render(image, to: output, bounds: target, colorSpace: color)
    return output
  }
}
