import SwiftUI
import AVFoundation

@available(macOS 12.3, *)
struct MicrophoneAccess {
  var status: () -> AVAuthorizationStatus = { AVCaptureDevice.authorizationStatus(for: .audio) }
  var request: (@escaping () -> Void) -> Void = { completion in
    AVCaptureDevice.requestAccess(for: .audio) { _ in completion() }
  }
  var sources: () -> [MicrophoneInput.Source] = MicrophoneInput.sources
}

@available(macOS 12.3, *)
@MainActor
final class RecordingSetup: ObservableObject {
  @Published var options = MovieOptions.defaults()
  @Published var expanded = ""
  @Published var sources = [MicrophoneInput.Source]()
  @Published var warning = ""
  @Published var needsPermission = false
  @Published var requesting = false
  @Published var level = Float(0)
  @Published var monitoring = false
  var openSettings: (() -> Void)?
  var permissionPrompt: ((Bool) -> Void)?
  var start: ((MovieOptions) -> Void)?
  var close: (() -> Void)?
  private var meter: MicrophoneMeter?
  private var active = true
  private var pending = false
  private let access: MicrophoneAccess

  init(access: MicrophoneAccess = MicrophoneAccess()) { self.access = access }

  var deviceName: String {
    options.device.isEmpty ? "系统默认麦克风" : sources.first { $0.id == options.device }?.name ?? "设备已断开"
  }

  func chooseMic(_ id: String) {
    stopMeter()
    options.device = id
    expanded = ""
    warning = ""
  }

  func toggleMicrophone() {
    stopMeter()
    expanded = ""
    warning = ""
    needsPermission = false
    options.microphone.toggle()
    if options.microphone { checkPermission() }
  }

  func checkPermission() {
    guard active, options.microphone else { return }
    switch access.status() {
    case .authorized:
      needsPermission = false
      warning = ""
      sources = access.sources()
      if sources.isEmpty { warning = "没有可用麦克风。请连接设备后重新检查，或关闭麦克风。" }
      else if !options.device.isEmpty && !sources.contains(where: { $0.id == options.device }) {
        warning = "选定的麦克风已断开，请重新选择。"
      }
    case .notDetermined:
      guard !requesting else { return }
      requesting = true
      permissionPrompt?(true)
      access.request { [weak self] in
        DispatchQueue.main.async { [weak self] in
          guard let self, self.active else { return }
          self.requesting = false
          self.permissionPrompt?(false)
          if self.access.status() == .notDetermined {
            self.warning = "系统还没有返回麦克风授权，请重新检查或关闭麦克风。"
          } else { self.checkPermission() }
        }
      }
    default:
      stopMeter()
      sources = []
      needsPermission = true
      warning = "未获麦克风权限。请前往系统设置允许，或关闭麦克风继续。"
    }
  }

  func test() {
    guard active, options.microphone else { return }
    if monitoring { stopMeter(); return }
    checkPermission()
    guard !needsPermission, !requesting, warning.isEmpty else { return }
    let next = MicrophoneMeter()
    meter = next
    monitoring = true
    next.start(id: options.device) { [weak self, weak next] peak, warning in
      guard let self, let next, self.meter === next else { return }
      self.level = peak
      if let warning { self.stopMeter(); self.warning = warning }
    }
  }

  private func stopMeter() {
    meter?.stop()
    meter = nil
    level = 0
    monitoring = false
  }

  func invalidate() {
    active = false
    stopMeter()
  }

  func confirm() {
    guard !pending, active else { return }
    if options.microphone {
      checkPermission()
      guard !requesting, !needsPermission, warning.isEmpty else { return }
    }
    pending = true
    stopMeter()
    start?(options)
  }
}

@available(macOS 12, *)
struct CaptureMeter: View {
  var level: Float
  var body: some View {
    HStack(spacing: 2) {
      ForEach(0..<9, id: \.self) { i in
        let lit = Float(i) < sqrt(max(0, level)) * 9
        Capsule().fill(lit ? (i > 7 ? CaptureTheme.coral : CaptureTheme.mint) : .white.opacity(0.19))
          .frame(width: 2.5, height: CGFloat([6, 11, 16, 12, 20, 14, 9, 12, 6][i]))
      }
    }.accessibilityLabel("电平 \(Int(min(1, level) * 100))%")
  }
}

@available(macOS 12.3, *)
struct RecordingSetupView: View {
  @ObservedObject var model: RecordingSetup
  let size: CGSize
  let masked: Bool
  let available: CGFloat

  private var details: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        Image(systemName: "display")
        Text("\(Int(size.width)) × \(Int(size.height)) px").font(.system(size: 13, weight: .medium, design: .monospaced))
        Spacer()
        Text("原始像素").foregroundColor(CaptureTheme.mint).font(.caption)
      }.padding(11).background(Color.black.opacity(0.16)).cornerRadius(10)
      if masked {
        Label("隐私区域将固定实色遮挡，不随内容滚动。其他标注不录入视频。", systemImage: "lock.fill")
          .font(.caption).foregroundColor(CaptureTheme.mint).fixedSize(horizontal: false, vertical: true)
      }
      VStack(alignment: .leading, spacing: 7) {
        HStack { Text("声音来源"); Spacer(); Text(soundName).font(.caption).foregroundColor(CaptureTheme.subtle) }
        VStack(spacing: 0) {
          sound("系统声音", "speaker.wave.2", MovieOptions.supportsSystem ? "可能包含其他软件和通知声音" : "需要 macOS 13 或更高版本",
                enabled: model.options.system, allowed: MovieOptions.supportsSystem) {
            model.options.system.toggle()
          }
          Divider().padding(.horizontal, 10)
          sound("麦克风", "mic", "录制讲解和周围声音", enabled: model.options.microphone, allowed: !model.requesting) {
            model.toggleMicrophone()
          }
        }.background(Color.white.opacity(0.042)).cornerRadius(11)
          .overlay(RoundedRectangle(cornerRadius: 11).stroke(.white.opacity(0.1)))
        if model.options.microphone && !model.needsPermission && !model.requesting {
          microphone
        }
        if model.requesting { Text("正在等待麦克风授权…").font(.caption) }
        if !model.warning.isEmpty {
          Text(model.warning).fixedSize(horizontal: false, vertical: true).foregroundColor(CaptureTheme.coral).font(.caption)
          HStack {
            if model.needsPermission { Button("打开系统设置") { model.openSettings?() } }
            Button("重新检查") { model.checkPermission() }
          }.buttonStyle(CaptureButtonStyle(compact: true))
        }
        if model.options.audio {
          Button { model.expanded = model.expanded == "level" ? "" : "level" } label: {
            HStack { Text("调节录制音量"); Spacer(); Image(systemName: model.expanded == "level" ? "chevron.up" : "chevron.down") }
              .contentShape(Rectangle())
          }.buttonStyle(.plain).font(.caption).foregroundColor(CaptureTheme.subtle).padding(.vertical, 2)
          if model.expanded == "level" {
            if model.options.system { gain("系统", value: $model.options.systemGain) }
            if model.options.microphone { gain("话筒", value: $model.options.micGain) }
          }
        }
      }
      Divider()
      row("视频编码") {
        CaptureChoices(options: MovieOptions.Codec.allCases, current: model.options.codec, title: { $0.rawValue }) {
          model.options.codec = $0
        }
      }
      row("帧率") {
        CaptureChoices(options: [30, 60], current: model.options.fps, title: { "\($0) 帧" }) { model.options.fps = $0 }
      }
      row("倒计时") {
        CaptureChoices(options: [0, 3, 5], current: model.options.delay, title: { $0 == 0 ? "关" : "\($0) 秒" }) { model.options.delay = $0 }
      }
      Divider()
      HStack {
        Label("约 \(model.options.megabytes(size)) MB/分钟", systemImage: "internaldrive")
        Spacer()
        Text("按目标码率估算").foregroundColor(CaptureTheme.subtle)
      }.font(.caption)
      Text(model.options.codec == .hevc ? "HEVC 优先减小体积，旧设备可能无法播放。" : "H.264 兼容更多浏览器和聊天软件。")
        .foregroundColor(CaptureTheme.subtle).font(.caption)
    }
  }

  private var soundName: String {
    if model.options.system { return model.options.microphone ? "系统和麦克风" : "仅系统" }
    return model.options.microphone ? "仅麦克风" : "静音"
  }

  private func sound(_ title: String, _ symbol: String, _ detail: String, enabled: Bool,
                     allowed: Bool, run: @escaping () -> Void) -> some View {
    Button(action: run) {
      HStack(spacing: 11) {
        Image(systemName: symbol).foregroundColor(CaptureTheme.mint)
          .frame(width: 30, height: 30).background(CaptureTheme.mint.opacity(0.1)).cornerRadius(9)
        VStack(alignment: .leading, spacing: 3) {
          Text(title)
          Text(detail).font(.system(size: 11)).foregroundColor(CaptureTheme.subtle)
        }
        Spacer()
        Capsule().fill(enabled ? CaptureTheme.mint : Color.white.opacity(0.16))
          .frame(width: 35, height: 21)
          .overlay(Circle().fill(enabled ? CaptureTheme.ink : Color.white).frame(width: 16, height: 16)
            .offset(x: enabled ? 7 : -7))
      }.padding(11).contentShape(Rectangle())
    }.buttonStyle(.plain).disabled(!allowed).opacity(allowed ? 1 : 0.62)
      .accessibilityValue(enabled ? "开" : "关")
  }

  private var microphone: some View {
    VStack(spacing: 6) {
      HStack(spacing: 5) {
        Button {
          model.checkPermission()
          model.expanded = model.expanded == "mic" ? "" : "mic"
        } label: {
          HStack(spacing: 6) {
            Image(systemName: "mic")
            Text(model.deviceName).lineLimit(1)
            Image(systemName: "chevron.down").font(.caption2)
            Spacer()
          }.contentShape(Rectangle())
        }.buttonStyle(.plain).foregroundColor(CaptureTheme.subtle)
        if model.monitoring { CaptureMeter(level: model.level) }
        Button(model.monitoring ? "结束试音" : "试音") { model.test() }.buttonStyle(CaptureButtonStyle(compact: true))
      }.font(.callout)
      if model.expanded == "mic" {
        ForEach([MicrophoneInput.Source(id: "", name: "系统默认麦克风")] + model.sources) { source in
          Button { model.chooseMic(source.id) } label: {
            HStack {
              Text(verbatim: source.name).lineLimit(1)
              Spacer()
              if source.id == model.options.device { Image(systemName: "checkmark").foregroundColor(CaptureTheme.mint) }
            }.frame(maxWidth: .infinity)
          }.buttonStyle(CaptureButtonStyle(compact: true))
        }
      }
    }
  }

  private func gain(_ title: String, value: Binding<Float>) -> some View {
    row(title) {
      CaptureChoices(options: [Float(0.5), 0.8, 1, 1.25], current: value.wrappedValue, title: { "\(Int(($0 * 100).rounded()))%" }) {
        value.wrappedValue = $0
      }
    }
  }

  private func row<Content: View>(_ text: String, @ViewBuilder choices: () -> Content) -> some View {
    HStack { Text(text).frame(width: 70, alignment: .leading); choices() }
  }

  var body: some View {
    CaptureCard(padding: 18) {
      VStack(alignment: .leading, spacing: 14) {
        HStack {
          Image(systemName: "video").foregroundColor(CaptureTheme.coral)
          Text("录制屏幕").font(.system(size: 16, weight: .semibold))
          Spacer()
          Text("MP4").font(.system(size: 10, design: .monospaced)).padding(4).background(.white.opacity(0.09)).cornerRadius(5)
          CaptureIcon(title: "返回截图", symbol: "xmark", size: 24) { model.close?() }
        }
        ScrollView { details.padding(.trailing, 3) }.frame(height: max(160, min(available - 145, masked ? 500 : 430)))
        HStack {
          Button("取消") { model.close?() }.buttonStyle(CaptureButtonStyle())
          Button { model.confirm() } label: {
            Label("开始录制", systemImage: "record.circle").frame(maxWidth: .infinity)
          }.buttonStyle(CaptureButtonStyle(accent: CaptureTheme.coral)).disabled(model.requesting || model.needsPermission)
        }
      }.frame(width: 324)
    }
  }
}
