import SwiftUI
import AVFoundation
import Photos
import ServiceManagement
import UserNotifications
import CoreBluetooth
import Speech

/// Permission inspection is user initiated. No library access, captures or
/// authorization requests are made while presenting this list.
@available(macOS 12, *)
struct MacPermissionSnapshot {
  var disk: MacDiskAccess = .unknown
  var states: [MacSettings.Pane: String] = [:]

  @MainActor static func read() async -> Self {
    var result = Self()
    result.disk = await Task.detached(priority: .utility) { MacDiskAccess.probe() }.value
    guard !Task.isCancelled else { return result }
    switch PHPhotoLibrary.authorizationStatus(for: .readWrite) {
    case .authorized: result.states[.photos] = "已允许"
    case .limited: result.states[.photos] = "部分照片"
    case .denied: result.states[.photos] = "未允许"
    case .restricted: result.states[.photos] = "系统限制"
    default: result.states[.photos] = "尚未请求"
    }
    switch AVCaptureDevice.authorizationStatus(for: .audio) {
    case .authorized: result.states[.microphone] = "已允许"
    case .denied: result.states[.microphone] = "未允许"
    case .restricted: result.states[.microphone] = "系统限制"
    default: result.states[.microphone] = "尚未请求"
    }
    result.states[.screen] = CGPreflightScreenCaptureAccess() ? "可录制" : "未获授权"
    switch AVCaptureDevice.authorizationStatus(for: .video) {
    case .authorized: result.states[.camera] = "已允许"
    case .denied: result.states[.camera] = "未允许"
    case .restricted: result.states[.camera] = "系统限制"
    default: result.states[.camera] = "尚未请求"
    }
    switch CBManager.authorization {
    case .allowedAlways: result.states[.bluetooth] = "已允许"
    case .denied: result.states[.bluetooth] = "未允许"
    case .restricted: result.states[.bluetooth] = "系统限制"
    default: result.states[.bluetooth] = "尚未请求"
    }
    switch SFSpeechRecognizer.authorizationStatus() {
    case .authorized: result.states[.speech] = "已允许"
    case .denied: result.states[.speech] = "未允许"
    case .restricted: result.states[.speech] = "系统限制"
    default: result.states[.speech] = "尚未请求"
    }
    if Bundle.main.bundleURL.pathExtension == "app", Bundle.main.bundleIdentifier != nil {
      if #available(macOS 13, *) {
        switch SMAppService.mainApp.status {
        case .enabled: result.states[.login] = "已启用"
        case .requiresApproval: result.states[.login] = "待批准"
        case .notRegistered: result.states[.login] = "未启用"
        default: break
        }
      }
      let settings = await UNUserNotificationCenter.current().notificationSettings()
      switch settings.authorizationStatus {
      case .authorized: result.states[.notifications] = "已允许"
      case .denied: result.states[.notifications] = "未允许"
      case .provisional: result.states[.notifications] = "静默送达"
      default: result.states[.notifications] = "尚未请求"
      }
    }
    return result
  }
}

@available(macOS 12, *)
struct MacPermissionsView: View {
  @ObservedObject var finder: FinderController
  let trash: MacTrashWatch
  var review: MacReviewSession?
  var island = false
  var inspect: () async -> MacPermissionSnapshot = { await MacPermissionSnapshot.read() }
  @State private var snapshot: MacPermissionSnapshot?
  @State private var revision = 0

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 13) {
        HStack {
          Text("磁盘与文件").font(.headline)
          Spacer()
          Button { revision &+= 1 } label: { Label("重新检查", systemImage: "arrow.clockwise") }
        }
        MacCard(spacing: 13) {
          row(.disk, "扫描废纸篓、浏览器资料等受保护位置时可能需要。此权限范围较广，只检查指定文件夹时通常无需开启。",
            status: snapshot?.disk.label ?? "正在检查…")
          Divider()
          row(.files, "分别管理桌面、文稿、下载目录以及外置或网络磁盘。也可在扫描时手动选择文件夹。")
          if #available(macOS 13, *) {
            Divider()
            row(.appManagement, "移除其他应用程序受限时检查此项。只查看应用列表无需开启。")
          }
        }
        Text("这里只检查废纸篓目录能否打开，不读取其中的文件。完全磁盘访问权限的开关以系统设置为准。")
          .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        Text("照片与录制").font(.headline).padding(.top, 4)
        MacCard(spacing: 13) {
          row(.photos, "在「相似照片」中比较系统照片图库。")
          Divider()
          row(.screen, "截图、取色、提取文字及录屏时读取屏幕。")
          Divider()
          row(.microphone, island ? "用于麦克风录屏、试音和提词器语音跟读。" : "用于麦克风录屏或试音。")
        }
        if island {
          Text("灵动岛").font(.headline).padding(.top, 4)
          MacCard(spacing: 13) {
            row(.camera, "点按开启镜像后在本机预览画面，收起即停止。")
            Divider()
            row(.speech, "在提词器中按朗读进度滚动，只使用设备上的语音识别。")
            Divider()
            row(.bluetooth, "查看已连接设备公开的电量，不扫描附近设备。")
            Divider()
            row(.automation, "按需连接音乐或 Spotify，读取当前曲目并控制播放。")
          }
        }
        Text("系统集成").font(.headline).padding(.top, 4)
        MacCard(spacing: 13) {
          row(.notifications, "在 Mac 上接收方舟的系统提醒。")
          Divider()
          row(.finder, "在访达右键菜单中使用压缩、剪切和新建文件等操作。",
            status: !finder.canConfigure ? "需要完整安装包" : finder.enabled ? "已启用" : "未启用")
          Divider()
          row(.login, "查看方舟登录时自动启动的设置。")
        }
      }.padding(18)
    }.buttonStyle(LauncherButtonStyle())
      .task(id: revision) {
        finder.refresh()
        let next = await inspect()
        if !Task.isCancelled { snapshot = next }
      }
      .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
        revision &+= 1
      }
  }

  private func row(_ pane: MacSettings.Pane, _ detail: String, status: String? = nil) -> some View {
    HStack(alignment: .top, spacing: 11) {
      Image(systemName: pane.symbol).font(.system(size: 16, weight: .medium))
        .foregroundColor(LauncherStyle.accent).frame(width: 34, height: 34)
        .background(LauncherStyle.accent.opacity(0.09), in: RoundedRectangle(cornerRadius: 10))
      VStack(alignment: .leading, spacing: 5) {
        HStack(spacing: 8) {
          Text(verbatim: pane.title).fontWeight(.medium)
          if let label = status ?? snapshot?.states[pane] {
            Text(verbatim: label).font(.caption).foregroundColor(pane == .disk && snapshot?.disk == .restricted ? .orange : .secondary)
          }
        }
        Text(verbatim: detail).font(.callout).lineSpacing(2).foregroundStyle(.secondary)
          .fixedSize(horizontal: false, vertical: true)
      }.frame(maxWidth: .infinity, alignment: .leading)
      Button {
        if pane == .finder { finder.manage(); return }
        let recheck = review?.permissionReturn()
        MacSettings.open(pane) {
          if [.disk, .files, .appManagement].contains(pane) { recheck?() }
          revision &+= 1
          if pane == .disk && !trash.issue.isEmpty { trash.recheck() }
        }
      } label: {
        Label("去设置", systemImage: "arrow.up.right")
      }.disabled(pane == .finder && (!finder.canConfigure || finder.openingSettings))
        .accessibilityLabel("打开" + pane.title + "设置")
    }
  }
}
