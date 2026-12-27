import SwiftUI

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
          row(.disk, "这里仅验证废纸篓目录能否打开，不读取其中的文件。其他目录的访问范围以系统设置为准。")
          Divider()
          row(.files, "分别管理桌面、文稿、下载目录以及外置或网络磁盘。也可在扫描时手动选择文件夹。")
          if #available(macOS 13, *) {
            Divider()
            row(.appManagement, "移除其他应用程序受限时检查此项。只查看应用列表无需开启。")
          }
        }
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
            status: !finder.canConfigure ? .managed("需要完整安装包") : finder.enabled ? .enabled : .disabled("未启用"))
          Divider()
          row(.login, "查看方舟登录时自动启动的设置。")
        }
      }.padding(18)
    }.buttonStyle(LauncherButtonStyle())
      .task(id: revision) {
        // Returning from Settings can deliver key, activation and callback
        // events together. Let the system finish updating before one read.
        if revision != 0 {
          do { try await Task.sleep(nanoseconds: 350_000_000) } catch { return }
        }
        finder.refresh()
        let next = await inspect()
        guard !Task.isCancelled else { return }
        snapshot = next
        if next[.disk].active && trash.needsAccess { trash.recheck() }
      }
      .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
        revision &+= 1
      }
  }

  private func row(_ pane: MacSettings.Pane, _ detail: String, status: MacPermissionStatus? = nil) -> some View {
    let state = status ?? snapshot?[pane] ?? .reading
    return HStack(alignment: .top, spacing: 11) {
      Image(systemName: pane.symbol).font(.system(size: 16, weight: .medium))
        .foregroundColor(LauncherStyle.accent).frame(width: 34, height: 34)
        .background(LauncherStyle.accent.opacity(0.09), in: RoundedRectangle(cornerRadius: 10))
      VStack(alignment: .leading, spacing: 5) {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          Text(verbatim: pane.title).fontWeight(.medium)
          Text(verbatim: state.label).font(.caption.weight(.medium))
            .foregroundColor(state.active ? LauncherStyle.accent : .secondary)
            .padding(.horizontal, 6).padding(.vertical, 2)
            .background((state.active ? LauncherStyle.accent : Color.secondary).opacity(0.10), in: Capsule())
        }
        Text(verbatim: detail).font(.callout).lineSpacing(2).foregroundStyle(.secondary)
          .fixedSize(horizontal: false, vertical: true)
      }.frame(maxWidth: .infinity, alignment: .leading)
      Button {
        if pane == .finder { finder.manage(); return }
        let recheck = (review?.report?.progress.access.count ?? 0) > 0 ? review?.permissionReturn() : nil
        MacSettings.open(pane, active: state.active) {
          if [.disk, .files, .appManagement].contains(pane) { recheck?() }
          revision &+= 1
        }
      } label: {
        Label(state.button, systemImage: "arrow.up.right")
      }.fixedSize().disabled(state == .reading || (pane == .finder && (!finder.canConfigure || finder.openingSettings)))
        .accessibilityLabel(state.button + pane.title + "设置")
    }
  }
}
