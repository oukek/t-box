import AppKit
import FinderSync
import ServiceManagement

/// Destinations are fixed by native code. The host never accepts a settings URL
/// or an application to drag from a web page.
enum MacSettings {
  enum Pane: String, CaseIterable, Identifiable {
    case disk = "Privacy_AllFiles", camera = "Privacy_Camera", microphone = "Privacy_Microphone"
    case screen = "Privacy_ScreenCapture", automation = "Privacy_Automation", photos = "Privacy_Photos"
    case files = "Privacy_FilesAndFolders"
    case bluetooth = "Privacy_Bluetooth", speech = "Privacy_SpeechRecognition"
    case appManagement = "Privacy_AppBundles"
    case finder, login, notifications, keyboard
    var id: String { rawValue }

    var title: String { displayTitle(major: ProcessInfo.processInfo.operatingSystemVersion.majorVersion) }
    var guideTitle: String { self == .keyboard ? "方舟 · 快捷键设置" : "方舟 · 权限引导" }

    func displayTitle(major: Int) -> String {
      switch self {
      case .disk: return "完全磁盘访问权限"
      case .files: return "文件与文件夹"
      case .appManagement: return major >= 27 ? "App管理" : "App 管理"
      case .camera: return "摄像头"
      case .microphone: return "麦克风"
      case .screen: return major < 14 ? "屏幕录制" : major >= 26 ? "录屏与系统录音" : "屏幕与系统音频录制"
      case .automation: return "自动化"
      case .bluetooth: return "蓝牙"
      case .speech: return "语音识别"
      case .photos: return "照片"
      case .finder: return "访达扩展"
      case .login: return (15...26).contains(major) ? "登录项与扩展" : "登录项"
      case .notifications: return "通知"
      case .keyboard: return "键盘快捷键"
      }
    }

    var symbol: String {
      switch self {
      case .disk: return "internaldrive"
      case .files: return "folder"
      case .appManagement: return "square.grid.2x2"
      case .camera: return "video"
      case .microphone: return "mic"
      case .screen: return "rectangle.dashed"
      case .automation: return "command"
      case .bluetooth: return "headphones"
      case .speech: return "waveform"
      case .photos: return "photo.on.rectangle"
      case .finder: return "cursorarrow.click.2"
      case .login: return "power"
      case .notifications: return "bell"
      case .keyboard: return "keyboard"
      }
    }

    enum Addition: Equatable { case none, picker, pickerAndDrag }

    // macOS 27.3 moved Full Disk Access to a picker. Don't offer a drop
    // target on systems where Settings silently ignores the file URL.
    func addition(on version: OperatingSystemVersion) -> Addition {
      let modern = version.majorVersion > 27 || version.majorVersion == 27 && version.minorVersion >= 3
      if self == .files && version.majorVersion >= 27 { return .picker }
      guard self == .disk || self == .screen || self == .appManagement && version.majorVersion >= 13 else { return .none }
      return modern ? .picker : .pickerAndDrag
    }

    func location(major: Int) -> String {
      let modern = major >= 13
      switch self {
      case .finder:
        // On recent systems "Finder" lists Quick Actions. Finder Sync is
        // grouped with File Providers by the system extension manager.
        if major >= 15 { return Pane.login.location(major: major) + " → 文件提供程序" }
        return modern ? "隐私与安全性 → 扩展 → 访达" : "扩展 → 访达"
      case .login: return modern ? "通用 → " + displayTitle(major: major) : "用户与群组 → 登录项"
      case .notifications: return modern ? "通知 → 应用程序通知" : "通知与专注模式 → 通知"
      case .keyboard: return modern ? "键盘 → 键盘快捷键 → 输入法" : "键盘 → 快捷键 → 输入法"
      default:
        let privacy = major >= 26 ? "隐私与安全 → " : modern ? "隐私与安全性 → " : "安全性与隐私 → 隐私 → "
        return privacy + displayTitle(major: major)
      }
    }

    func directions(major: Int) -> String? {
      guard major >= 13, ![.login, .finder, .notifications, .keyboard].contains(self) else { return nil }
      let name = displayTitle(major: major)
      return "若停在上一级，先点「" + name + "」进入列表。"
    }

    func instructions(app: String, reviewing: Bool, major: Int = ProcessInfo.processInfo.operatingSystemVersion.majorVersion) -> String {
      if reviewing {
        if self == .login { return "在列表里找到要查看的应用或服务，按需调整登录与后台运行设置。" }
        return "在列表中找到要检查的应用，按需调整它的权限。方舟的使用提醒不需要你给方舟开启这项权限。"
      }
      switch self {
      case .disk:
        return "已列出「\(app)」时直接查看开关。只需扫描指定目录，可在「文件与文件夹」中单独允许。"
      case .screen:
        return major >= 14 ? "需要截图时，请允许「\(app)」录制屏幕。仅允许录音无法截图。" : "找到「\(app)」，允许录制屏幕。"
      case .appManagement:
        return "仅在需要移除其他应用时检查「\(app)」的开关。只查看应用列表无需开启。"
      case .files:
        if major >= 27 { return "点开「\(app)」的详情，只允许要扫描的文件夹。也可以回方舟重新选择目录。" }
        return "展开「\(app)」，允许要扫描的目录或磁盘。未列出时请回到方舟，重新选择该文件夹。"
      case .photos:
        return "找到「\(app)」，选择允许访问的照片。若列表中没有方舟，请先在「相似照片」中点「系统照片图库」。"
      case .microphone:
        return "允许「\(app)」使用麦克风。未列出时，请先选择麦克风录屏或在提词器里开启语音跟读。"
      case .bluetooth:
        return "开启「\(app)」旁的开关。未列出时，请先在灵动岛的「设备电量」里点「启用蓝牙电量」。"
      case .speech:
        return "允许「\(app)」使用语音识别。未列出时，请先在提词器里点击「语音跟读」。"
      case .finder:
        if major >= 15 {
          return "开启「方舟访达右键」或「\(app)」，再点「完成」。若只看到登录项，请在「扩展」中按类别查看「文件提供程序」。"
        }
        return "打开「访达」旁的详情，勾选「方舟访达右键」。未列出时请确认方舟已装入「应用程序」。"
      case .login:
        return "在登录时打开或允许在后台的列表中找到「\(app)」，确认允许启动。"
      case .notifications:
        return "选中「\(app)」管理系统提醒。若未列出，请先在方舟中请求系统提醒权限。"
      case .keyboard:
        return "如果按 ⌃空格时切换了输入法，可更改或取消「选择上一个输入法」的快捷键。也可以保留系统设置，返回方舟换一个组合键。"
      case .automation:
        return "展开「\(app)」，允许控制选定的播放器。若未列出，请先打开播放器，再在灵动岛的音乐里连接。"
      case .camera:
        return "开启「\(app)」旁的开关。若未列出，请先在灵动岛的「镜像」中点「开启镜像」。"
      }
    }

    func urls(major: Int, bundle: String?) -> [URL] {
      var destinations: [String]
      switch self {
      case .login, .finder:
        if self == .finder {
          destinations = major >= 15 ? ["com.apple.LoginItems-Settings.extension?ExtensionItems", "com.apple.ExtensionsPreferences"] : ["com.apple.ExtensionsPreferences"]
        } else {
          destinations = major >= 13 ? ["com.apple.LoginItems-Settings.extension"] : ["com.apple.preference.users?LoginItems"]
        }
      case .keyboard:
        destinations = major >= 13 ? ["com.apple.Keyboard-Settings.extension?Shortcuts", "com.apple.Keyboard-Settings.extension"] : ["com.apple.preference.keyboard?Shortcuts"]
      case .notifications:
        destinations = major >= 13 ? ["com.apple.Notifications-Settings.extension"] : ["com.apple.preference.notifications"]
        if let bundle, !bundle.isEmpty, let name = bundle.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: ".-"))) {
          destinations.insert(destinations[0] + "?id=" + name, at: 0)
        }
      default:
        destinations = ["com.apple.preference.security?" + rawValue]
        if major >= 13 { destinations.insert("com.apple.settings.PrivacySecurity.extension?" + rawValue, at: 0) }
        destinations.append("com.apple.preference.security")
      }
      return destinations.compactMap { URL(string: "x-apple.systempreferences:" + $0) }
    }

    @MainActor func launch() -> Bool {
      if self == .login, #available(macOS 13, *) { SMAppService.openSystemSettingsLoginItems(); return true }
      if self == .finder { FIFinderSyncController.showExtensionManagementInterface(); return true }
      return openLink()
    }

    @MainActor func openLink() -> Bool {
      let links = urls(major: ProcessInfo.processInfo.operatingSystemVersion.majorVersion, bundle: Bundle.main.bundleIdentifier)
      return links.contains { NSWorkspace.shared.open($0) }
    }
  }

  @available(macOS 12, *)
  @MainActor private static var visit: MacSettingsVisit?

  @available(macOS 12, *)
  @discardableResult
  @MainActor static func open(_ pane: Pane, reviewing: Bool = false, active: Bool = false, onReturn: (() -> Void)? = nil) -> Bool {
    open(pane, from: NSApp.keyWindow ?? NSApp.mainWindow, reviewing: reviewing, active: active, onReturn: onReturn)
  }

  @available(macOS 12, *)
  @discardableResult
  @MainActor static func open(_ pane: Pane, from source: NSWindow?, reviewing: Bool = false, active: Bool = false,
                              onReturn: (() -> Void)? = nil) -> Bool {
    cancel()
    let session = MacSettingsVisit(pane: pane, source: source, reviewing: reviewing, active: active, onReturn: onReturn)
    visit = session
    return session.begin()
  }

  @available(macOS 12, *)
  @MainActor static func cancel() {
    visit?.finish(restore: false)
    visit = nil
  }

  @available(macOS 12, *)
  @MainActor static func ended(_ session: MacSettingsVisit) {
    if visit === session { visit = nil }
  }
}

/// Only the host-authorized Tauri command can request this fixed destination.
@_cdecl("ark_open_notification_settings")
@MainActor public func arkOpenNotificationSettings() -> Bool {
  if #available(macOS 12, *) { return MacSettings.open(.notifications) }
  return MacSettings.Pane.notifications.openLink()
}
