import SwiftUI

@available(macOS 12.3, *)
@MainActor
final class RecordingControls: ObservableObject {
  @Published var status = RecordingStatus()
  @Published var finishing = false
  var pause: (() -> Void)?
  var stop: (() -> Void)?
  var collapse: (() -> Void)?
  var elapsed: String {
    let seconds = Int(status.duration)
    return seconds >= 3600 ? String(format: "%d:%02d:%02d", seconds / 3600, (seconds / 60) % 60, seconds % 60) :
      String(format: "%02d:%02d", seconds / 60, seconds % 60)
  }
}

@available(macOS 12.3, *)
struct RecordingBar: View {
  @ObservedObject var model: RecordingControls
  let options: MovieOptions
  var available: CGFloat = .greatestFiniteMagnitude
  private var label: String {
    if model.finishing { return "正在封装…" }
    if model.status.frames == 0 { return "正在启动…" }
    return model.status.paused ? "已暂停" : "录制中"
  }
  private var hint: String? {
    let status = model.status
    if let left = status.remaining, left < 180 { return "空间不足 · 约剩 \(max(0, Int(left))) 秒" }
    if status.duration > 4 {
      if options.system && !status.hasSystem { return "尚未收到系统音频，请检查权限" }
      if options.microphone && !status.hasMic { return "未收到麦克风声音，请检查输入" }
    }
    if status.dropped > max(10, status.frames / 20) { return "设备负载较高 · 已跳过 \(status.dropped) 帧" }
    return nil
  }
  var body: some View {
    CaptureCard(padding: 8) {
      HStack(spacing: available >= 650 ? 12 : 7) {
        Image(systemName: "line.3.horizontal").foregroundColor(CaptureTheme.subtle)
          .frame(width: 22, height: 34).overlay(CaptureDragArea()).help("拖动控制条")
        Circle().fill(model.status.paused ? .yellow : CaptureTheme.coral).frame(width: 10, height: 10)
        VStack(alignment: .leading, spacing: 2) {
          HStack(spacing: 7) {
            Text(model.elapsed).font(.system(size: 14, weight: .semibold, design: .monospaced))
            Text(label).font(.caption).foregroundColor(CaptureTheme.subtle)
          }
          Text(hint ?? disk).font(.system(size: 10)).lineLimit(1).minimumScaleFactor(0.8)
            .foregroundColor(hint == nil ? CaptureTheme.subtle : CaptureTheme.coral)
        }.frame(width: 162, alignment: .leading)
        if options.system && available >= 570 { level("speaker.wave.2", model.status.systemLevel, "系统声音") }
        if options.microphone && available >= 570 { level("mic", model.status.microphoneLevel, "麦克风") }
        Button { model.pause?() } label: {
          Label(model.status.paused ? "继续" : "暂停", systemImage: model.status.paused ? "play.fill" : "pause.fill")
            .lineLimit(1).fixedSize()
        }.buttonStyle(CaptureButtonStyle(compact: true)).disabled(model.finishing || model.status.frames == 0)
        Button { model.stop?() } label: {
          Label("停止并保存…", systemImage: "stop.fill").lineLimit(1).fixedSize()
        }.buttonStyle(CaptureButtonStyle(accent: CaptureTheme.coral, compact: true)).disabled(model.finishing)
        CaptureIcon(title: "收起到菜单栏", symbol: "chevron.up", size: 22) { model.collapse?() }
          .disabled(model.finishing)
      }.fixedSize().padding(.horizontal, 4)
    }
  }

  private var disk: String {
    let text = ByteCountFormatter.string(fromByteCount: Int64(model.status.bytes), countStyle: .file)
    guard let remaining = model.status.remaining else { return text }
    return text + " · 约可录 " + (remaining > 3600 ? "\(Int(remaining / 3600)) 小时" : "\(Int(remaining / 60)) 分钟")
  }
  private func level(_ symbol: String, _ value: Float, _ title: String) -> some View {
    HStack(spacing: 5) {
      Image(systemName: symbol).foregroundColor(CaptureTheme.subtle)
      CaptureMeter(level: value)
    }.help(title)
  }
}
