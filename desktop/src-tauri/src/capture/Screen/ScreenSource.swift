import AppKit
import CoreImage
@preconcurrency import ScreenCaptureKit

struct CaptureFailure: LocalizedError {
  let message: String
  init(_ value: String) { message = value }
  var errorDescription: String? { message }
}

struct CaptureDisplay {
  let id: CGDirectDisplayID
  let frame: CGRect
  let visibleFrame: CGRect
  let pixels: CGSize

  init(id: CGDirectDisplayID, frame: CGRect, visibleFrame: CGRect, pixels: CGSize) {
    self.id = id
    self.frame = frame
    self.visibleFrame = visibleFrame
    self.pixels = pixels
  }

  @MainActor init?(_ screen: NSScreen) {
    guard let number = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber else { return nil }
    id = number.uint32Value
    frame = screen.frame
    visibleFrame = screen.visibleFrame
    pixels = CGSize(width: (frame.width * screen.backingScaleFactor).rounded(),
                    height: (frame.height * screen.backingScaleFactor).rounded())
  }
}

struct WindowTarget: Equatable {
  let id: CGWindowID
  let rect: CGRect
  let title: String
  let bounds: CGRect
  let pid: pid_t

  // Query just this window, even while a screen stream is idle. Compare the whole
  // window, not only the portion that intersected the capture display at selection.
  var unchanged: Bool {
    guard let list = CGWindowListCopyWindowInfo(.optionIncludingWindow, id) as? [[String: Any]],
          let row = list.first, row[kCGWindowOwnerPID as String] as? pid_t == pid,
          row[kCGWindowIsOnscreen as String] as? Bool == true,
          (row[kCGWindowAlpha as String] as? Double ?? 1) > 0.05,
          let data = row[kCGWindowBounds as String] as? [String: CGFloat] else { return false }
    return CGRect(dictionaryRepresentation: data as CFDictionary) == bounds
  }
}

struct FrozenScreen {
  let display: CaptureDisplay
  let image: CGImage
  let windows: [WindowTarget]
}

@available(macOS 12.3, *)
enum ScreenSource {
  static func filter(_ id: CGDirectDisplayID, content: SCShareableContent, excluding: Set<CGWindowID>) throws -> SCContentFilter {
    guard let display = content.displays.first(where: { $0.displayID == id }) else {
      throw CaptureFailure("显示器已断开，请重新选择屏幕")
    }
    let hidden = content.windows.filter { excluding.contains($0.windowID) }
    return SCContentFilter(display: display, excludingWindows: hidden)
  }

  // CGWindowList provides the actual front-to-back order. Its origin is at the
  // upper left of the primary display (which is not necessarily NSScreen.main).
  static func targets(on display: CaptureDisplay, excluding: Set<CGWindowID>) -> [WindowTarget] {
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
      as? [[String: Any]] else { return [] }
    let bounds = CGDisplayBounds(display.id)
    return list.compactMap { row in
      guard let id = row[kCGWindowNumber as String] as? UInt32, !excluding.contains(id),
            let data = row[kCGWindowBounds as String] as? [String: CGFloat],
            let rect = CGRect(dictionaryRepresentation: data as CFDictionary),
            let layer = row[kCGWindowLayer as String] as? Int, layer == 0,
            let pid = row[kCGWindowOwnerPID as String] as? pid_t,
            (row[kCGWindowAlpha as String] as? Double ?? 1) > 0.05 else { return nil }
      let overlap = rect.intersection(bounds)
      guard overlap.width > 36, overlap.height > 26 else { return nil }
      let local = overlap.offsetBy(dx: -bounds.minX, dy: -bounds.minY)
      let sx = display.pixels.width / bounds.width, sy = display.pixels.height / bounds.height
      return WindowTarget(id: id, rect: local.applying(.init(scaleX: sx, y: sy)).integral,
                          title: row[kCGWindowOwnerName as String] as? String ?? "窗口", bounds: rect, pid: pid)
    }
  }

  static func snapshot(displays: [CaptureDisplay], excluding: Set<CGWindowID>) async throws -> [FrozenScreen] {
    guard !displays.isEmpty else { throw CaptureFailure("未找到可用的显示器") }
    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
    return try await withThrowingTaskGroup(of: FrozenScreen.self) { group in
      for display in displays {
        let filter = try filter(display.id, content: content, excluding: excluding)
        group.addTask {
          let windows = targets(on: display, excluding: excluding)
          let image = try await capture(filter: filter, pixels: display.pixels)
          return FrozenScreen(display: display, image: image, windows: windows)
        }
      }
      var result = [FrozenScreen]()
      for try await frozen in group { result.append(frozen) }
      return result
    }
  }

  static func capture(filter: SCContentFilter, pixels: CGSize, region: CGRect? = nil) async throws -> CGImage {
    try Task.checkCancellation()
    let configuration = SCStreamConfiguration()
    configuration.width = Int(pixels.width)
    configuration.height = Int(pixels.height)
    configuration.showsCursor = false
    configuration.colorSpaceName = CGColorSpace.sRGB
    configuration.pixelFormat = kCVPixelFormatType_32BGRA
    if let region { configuration.sourceRect = region }
    let image = try await readStill {
      if #available(macOS 14, *) {
        configuration.captureResolution = .best
        return try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration)
      } else {
        return try await FirstScreenFrame().image(filter: filter, configuration: configuration)
      }
    }
    try Task.checkCancellation()
    guard image.width == configuration.width, image.height == configuration.height else {
      throw CaptureFailure("屏幕分辨率发生变化，请重新框选")
    }
    return image
  }

  // ScreenCaptureKit sometimes cannot acquire the first still frame while a window is
  // closing. Keep the exact same filter, never broaden the capture or retry a user stop.
  static func readStill(_ read: () async throws -> CGImage) async throws -> CGImage {
    try Task.checkCancellation()
    do { return try await read() }
    catch let error as SCStreamError where error.code == .internalError || error.code == .failedToStart {
      try await Task.sleep(nanoseconds: 140_000_000)
      try Task.checkCancellation()
      guard CGPreflightScreenCaptureAccess() else { throw error }
      return try await read()
    }
  }

  static func completeFrame(_ sample: CMSampleBuffer) -> Bool {
    guard sample.isValid,
          let info = (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]])?.first,
          let raw = info[.status] as? Int else { return false }
    return SCFrameStatus(rawValue: raw) == .complete
  }
}

// macOS 12.3–13 does not have SCScreenshotManager. This stream never requests
// audio and is stopped on the first complete frame, timeout, error or cancellation.
@available(macOS 12.3, *)
private final class FirstScreenFrame: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
  private var pending: CheckedContinuation<CGImage, Error>?
  private var stream: SCStream?
  private let queue = DispatchQueue(label: "cn.tboxos.capture.still")

  func image(filter: SCContentFilter, configuration: SCStreamConfiguration) async throws -> CGImage {
    try await withTaskCancellationHandler(operation: {
      try await withCheckedThrowingContinuation { continuation in
        queue.async { [self] in
          self.pending = continuation
          let stream = SCStream(filter: filter, configuration: configuration, delegate: self)
          self.stream = stream
          do {
            try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: self.queue)
            stream.startCapture { error in
              if let error { self.queue.async { self.finish(.failure(error)) } }
            }
            self.queue.asyncAfter(deadline: .now() + 5) { [weak self] in
              self?.finish(.failure(CaptureFailure("屏幕取景超时，请重试")))
            }
          } catch { self.finish(.failure(error)) }
        }
      }
    }, onCancel: { self.queue.async { self.finish(.failure(CancellationError())) } })
  }

  func stream(_ stream: SCStream, didStopWithError error: Error) {
    queue.async { self.finish(.failure(error)) }
  }

  func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
    guard pending != nil, type == .screen, ScreenSource.completeFrame(sample),
          let pixels = sample.imageBuffer else { return }
    let frame = CIImage(cvPixelBuffer: pixels)
    guard let image = CIContext().createCGImage(frame, from: frame.extent) else { return }
    finish(.success(image))
  }

  private func finish(_ result: Result<CGImage, Error>) {
    guard let pending else { return }
    self.pending = nil
    stream?.stopCapture(completionHandler: nil)
    stream = nil
    pending.resume(with: result)
  }
}
