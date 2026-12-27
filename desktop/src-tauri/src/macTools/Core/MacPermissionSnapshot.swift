import AppKit
import AVFoundation
import Photos
import ServiceManagement
import UserNotifications
import CoreBluetooth
import Speech

/// A link to Settings is not evidence that anything is missing. Keep
/// per-folder and per-target controls distinct from actual system denials.
enum MacPermissionStatus: Equatable {
  case active(String), managed(String), check(String), disabled(String), notRequested, reading
  static let allowed = Self.active("已允许")
  static let enabled = Self.active("已启用")

  var label: String {
    switch self {
    case .active(let text), .managed(let text), .check(let text), .disabled(let text): return text
    case .notRequested: return "使用时询问"
    case .reading: return "正在检查…"
    }
  }

  var active: Bool {
    if case .active = self { return true }
    return false
  }

  var button: String {
    switch self {
    case .active: return "管理"
    case .disabled: return "去开启"
    case .check: return "检查"
    case .managed, .notRequested, .reading: return "查看"
    }
  }
}

extension MacDiskAccess {
  var status: MacPermissionStatus {
    switch self {
    case .available: return .active("废纸篓可读")
    case .restricted: return .check("废纸篓受限")
    case .unknown: return .managed("系统管理")
    }
  }
}

/// Read statuses only. No request prompts, captures, enumeration of a
/// directory or access to the Photos library when opening this page.
@available(macOS 12, *)
struct MacPermissionSnapshot {
  var states: [MacSettings.Pane: MacPermissionStatus] = [:]

  subscript(pane: MacSettings.Pane) -> MacPermissionStatus {
    states[pane] ?? .managed("系统管理")
  }

  @MainActor static func read() async -> Self {
    var result = Self()
    let disk = await Task.detached(priority: .utility) { MacDiskAccess.probe() }.value
    result.states[.disk] = disk.status
    result.states[.files] = .managed("按文件夹授权")
    result.states[.appManagement] = .managed("系统管理")
    result.states[.automation] = .managed("按应用授权")
    guard !Task.isCancelled else { return result }
    switch PHPhotoLibrary.authorizationStatus(for: .readWrite) {
    case .authorized: result.states[.photos] = .allowed
    case .limited: result.states[.photos] = .active("部分照片")
    case .denied: result.states[.photos] = .disabled("未允许")
    case .restricted: result.states[.photos] = .managed("系统限制")
    default: result.states[.photos] = .notRequested
    }
    switch AVCaptureDevice.authorizationStatus(for: .audio) {
    case .authorized: result.states[.microphone] = .allowed
    case .denied: result.states[.microphone] = .disabled("未允许")
    case .restricted: result.states[.microphone] = .managed("系统限制")
    default: result.states[.microphone] = .notRequested
    }
    result.states[.screen] = CGPreflightScreenCaptureAccess() ? .active("可录屏") : .check("当前不可录屏")
    switch AVCaptureDevice.authorizationStatus(for: .video) {
    case .authorized: result.states[.camera] = .allowed
    case .denied: result.states[.camera] = .disabled("未允许")
    case .restricted: result.states[.camera] = .managed("系统限制")
    default: result.states[.camera] = .notRequested
    }
    switch CBManager.authorization {
    case .allowedAlways: result.states[.bluetooth] = .allowed
    case .denied: result.states[.bluetooth] = .disabled("未允许")
    case .restricted: result.states[.bluetooth] = .managed("系统限制")
    default: result.states[.bluetooth] = .notRequested
    }
    switch SFSpeechRecognizer.authorizationStatus() {
    case .authorized: result.states[.speech] = .allowed
    case .denied: result.states[.speech] = .disabled("未允许")
    case .restricted: result.states[.speech] = .managed("系统限制")
    default: result.states[.speech] = .notRequested
    }
    if Bundle.main.bundleURL.pathExtension == "app", Bundle.main.bundleIdentifier != nil {
      if #available(macOS 13, *) {
        switch SMAppService.mainApp.status {
        case .enabled: result.states[.login] = .enabled
        case .requiresApproval: result.states[.login] = .disabled("待批准")
        case .notRegistered: result.states[.login] = .managed("未启用")
        default: break
        }
      }
      let settings = await UNUserNotificationCenter.current().notificationSettings()
      switch settings.authorizationStatus {
      case .authorized: result.states[.notifications] = .allowed
      case .denied: result.states[.notifications] = .disabled("未允许")
      case .provisional: result.states[.notifications] = .active("静默送达")
      default: result.states[.notifications] = .notRequested
      }
    }
    return result
  }
}
