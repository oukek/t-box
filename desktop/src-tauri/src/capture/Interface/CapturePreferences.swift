import AppKit
import AVFoundation
import SwiftUI

@available(macOS 12, *)
struct CapturePreferences: View {
  private let settings: CaptureSettings
  private let close: () -> Void
  private let privacy: ((Bool) -> Void)?
  private let recover: (() -> Void)?
  @State private var format: CaptureColor.Format
  @State private var remember: Bool
  @State private var smart: Bool
  @State private var thumbnail: Bool
  @State private var history: Bool
  @State private var movie: MovieOptions
  @State private var screenAllowed = CGPreflightScreenCaptureAccess()
  @State private var micAllowed = AVCaptureDevice.authorizationStatus(for: .audio) == .authorized

  init(settings: CaptureSettings, privacy: ((Bool) -> Void)? = nil, recover: (() -> Void)? = nil,
       close: @escaping () -> Void) {
    self.settings = settings
    self.privacy = privacy
    self.recover = recover
    self.close = close
    _format = State(initialValue: settings.format)
    _remember = State(initialValue: settings.remember)
    _smart = State(initialValue: settings.smart)
    _thumbnail = State(initialValue: settings.thumbnail)
    _history = State(initialValue: settings.history)
    _movie = State(initialValue: settings.recording)
  }

  private func toggle(_ title: String, _ value: Binding<Bool>) -> some View {
    Button { value.wrappedValue.toggle() } label: {
      HStack {
        Text(title)
        Spacer()
        Image(systemName: value.wrappedValue ? "checkmark.circle.fill" : "circle").foregroundColor(CaptureTheme.mint)
      }.contentShape(Rectangle())
    }.buttonStyle(.plain).accessibilityValue(value.wrappedValue ? "开" : "关")
  }

  private func row<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
    HStack {
      Text(title).frame(width: 74, alignment: .leading).foregroundColor(CaptureTheme.subtle)
      content()
    }
  }

  private func save() {
    settings.format = format
    settings.remember = remember
    settings.smart = smart
    settings.thumbnail = thumbnail
    settings.history = history
    settings.recording = movie
    close()
  }

  var body: some View {
    CaptureCard(padding: 19) {
      VStack(alignment: .leading, spacing: 13) {
        HStack {
          Label("截图与录屏", systemImage: "viewfinder").font(.system(size: 16, weight: .semibold))
          Spacer()
          CaptureIcon(title: "关闭", symbol: "xmark", size: 24, run: close)
        }
        row("取色格式") {
          CaptureChoices(options: CaptureColor.Format.allCases, current: format, title: { $0.title }, choose: { format = $0 })
        }
        toggle("智能吸附区域 · Tab 切换范围", $smart)
        toggle("截图完成后显示悬浮预览", $thumbnail)
        toggle("加密保存截图历史 · 最近 50 张", $history)
        Text("仅保存最终图片。关闭后停止新增，可在截图历史中清空。").font(.caption).foregroundColor(CaptureTheme.subtle)
        toggle("记住画笔和标注样式", $remember)
        if CaptureShortcut.supported {
          Divider()
          Text("录屏默认选项").foregroundColor(CaptureTheme.mint)
          row("视频编码") {
            CaptureChoices(options: MovieOptions.Codec.allCases, current: movie.codec, title: { $0.rawValue }) { movie.codec = $0 }
          }
          row("帧率") { CaptureChoices(options: [30, 60], current: movie.fps, title: { "\($0) 帧" }) { movie.fps = $0 } }
          row("倒计时") {
            CaptureChoices(options: [0, 3, 5], current: movie.delay, title: { $0 == 0 ? "关" : "\($0) 秒" }) { movie.delay = $0 }
          }
          if MovieOptions.supportsSystem { toggle("默认录制系统声音", $movie.system) }
          Text("每次录屏前可调整选项。麦克风需要单独开启。").font(.caption).foregroundColor(CaptureTheme.subtle)
        }
        if let privacy {
          Divider()
          HStack(spacing: 8) {
            Button(screenAllowed ? "屏幕已授权 ↗" : "屏幕权限 ↗") { privacy(false) }
            Button(micAllowed ? "麦克风已授权 ↗" : "麦克风权限 ↗") { privacy(true) }
          }.buttonStyle(CaptureButtonStyle(compact: true))
        }
        HStack {
          if let recover { Button("待保存的录屏…", action: recover).buttonStyle(.plain).foregroundColor(CaptureTheme.mint) }
          Spacer()
          Button("取消", action: close).buttonStyle(CaptureButtonStyle())
          Button("保存", action: save).buttonStyle(CaptureButtonStyle(accent: CaptureTheme.mint))
        }.padding(.top, 3)
      }.frame(width: 320)
        .onReceive(NotificationCenter.default.publisher(for: NSWindow.didBecomeKeyNotification)) { _ in
          screenAllowed = CGPreflightScreenCaptureAccess()
          micAllowed = AVCaptureDevice.authorizationStatus(for: .audio) == .authorized
        }
    }
  }
}

@available(macOS 12, *)
extension CaptureController {
  func showPreferences() -> Bool {
    guard let settings, let screen = preferredScreen, !raiseIfActive() else { return false }
    let panel = CapturePanel(frame: .zero, level: .floating)
    message = panel
    let close: () -> Void = { [weak self] in self?.dismissMessage() }
    let recover: (() -> Void)? = archive?.pending().isEmpty == false ? { [weak self] in
      self?.dismissMessage()
      self?.showRecovery()
    } : nil
    panel.host(CapturePreferences(settings: settings, privacy: { [weak panel] microphone in
      guard let panel else { return }
      panel.orderOut(nil)
      let active = microphone ? AVCaptureDevice.authorizationStatus(for: .audio) == .authorized : CGPreflightScreenCaptureAccess()
      MacSettings.open(microphone ? .microphone : .screen, from: panel, active: active)
    }, recover: recover, close: close), centeredOn: screen.visibleFrame.center, in: screen.visibleFrame)
    panel.dismiss = close
    panel.onKey = { event in
      if event.keyCode == 53 { close(); return true }
      return false
    }
    panel.makeKeyAndOrderFront(nil)
    return true
  }
}
