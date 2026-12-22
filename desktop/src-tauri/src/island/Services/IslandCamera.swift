@preconcurrency import AVFoundation
import SwiftUI

/// Serializes all potentially blocking session transitions. No movie or photo output is installed.
private final class MirrorPipeline: @unchecked Sendable {
  let session = AVCaptureSession()
  private let queue = DispatchQueue(label: "ark.island.camera", qos: .userInitiated)

  func start(_ reply: @escaping (Bool) -> Void) {
    queue.async { [self] in
      guard let device = AVCaptureDevice.default(for: .video),
        let input = try? AVCaptureDeviceInput(device: device), session.canAddInput(input) else { reply(false); return }
      session.beginConfiguration()
      if session.canSetSessionPreset(.medium) { session.sessionPreset = .medium }
      session.addInput(input)
      session.commitConfiguration()
      session.startRunning()
      reply(session.isRunning)
    }
  }
  func stop() {
    queue.async { [self] in
      if session.isRunning { session.stopRunning() }
      for input in session.inputs { session.removeInput(input) }
    }
  }
}

@available(macOS 12, *)
@MainActor
final class IslandCamera: ObservableObject {
  private lazy var pipeline = MirrorPipeline()
  private var generation = UUID()
  @Published private(set) var running = false
  @Published private(set) var starting = false
  @Published private(set) var denied = false
  @Published private(set) var message = ""
  var session: AVCaptureSession { pipeline.session }

  func start() {
    guard !starting, !running else { return }
    starting = true
    denied = false
    message = ""
    let token = generation
    Task { [weak self] in
      let authorized = await AVCaptureDevice.requestAccess(for: .video)
      guard let self, self.generation == token else { return }
      guard authorized else {
        self.starting = false
        self.denied = true
        self.message = "请在隐私与安全性中允许方舟使用摄像头"
        return
      }
      self.pipeline.start { [weak self] success in
        DispatchQueue.main.async { [weak self] in
          guard let self, self.generation == token else { return }
          self.running = success
          self.starting = false
          if !success { self.message = "摄像头暂不可用，请检查设备或关闭其他占用相机的应用"; self.pipeline.stop() }
        }
      }
    }
  }
  func stop() {
    generation = UUID()
    if starting || running { pipeline.stop() }
    starting = false
    running = false
    denied = false
    message = ""
  }
}

@available(macOS 12, *)
struct IslandMirror: NSViewRepresentable {
  let session: AVCaptureSession
  func makeNSView(context: Context) -> NSView {
    let view = NSView()
    let layer = AVCaptureVideoPreviewLayer(session: session)
    layer.videoGravity = .resizeAspectFill
    if let connection = layer.connection, connection.isVideoMirroringSupported {
      connection.automaticallyAdjustsVideoMirroring = false
      connection.isVideoMirrored = true
    }
    view.wantsLayer = true
    view.layer = layer
    return view
  }
  func updateNSView(_ view: NSView, context: Context) {}
  static func dismantleNSView(_ view: NSView, coordinator: ()) {
    (view.layer as? AVCaptureVideoPreviewLayer)?.session = nil
  }
}
