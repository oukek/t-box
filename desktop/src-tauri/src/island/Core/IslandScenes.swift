import AppKit

struct IslandScenes: Codable, Equatable {
  struct Scene: Codable, Equatable, Identifiable {
    var id = UUID()
    var name: String
    var condition: String
    var stacks: [[String]]
  }
  var items = [Scene]()
  var fixed: UUID?
  var gestures = [String: String]()
  static func custom(_ id: String) -> Bool {
    id.range(
      of: #"^(native\.|plugin:|provider\.)[a-zA-Z0-9_.-]{1,80}$"#, options: .regularExpression)
      != nil
  }
  func match(front: String?, music: Bool, meeting: Bool, hour: Int, external: Bool) -> Scene? {
    if let fixed { return items.first { $0.id == fixed } }
    return items.first {
      switch $0.condition {
      case "music": return music
      case "meeting": return meeting
      case "night": return hour >= 20 || hour < 7
      case "external": return external
      default: return $0.condition == "app:" + (front ?? "") && front != nil
      }
    }
  }
}

@available(macOS 12, *)
extension IslandModel {
  var scenePreferences: IslandPreferences {
    var next = preferences
    if let scene = next.scenes?.match(
      front: extensions.frontmost, music: music.track?.playing == true,
      meeting: meetingStart != nil, hour: Calendar.current.component(.hour, from: Date()),
      external: NSScreen.screens.count > 1),
      scene.stacks.count == 3
    {
      next.stacks = scene.stacks
    }
    return next
  }
  func gesture(_ name: String) -> Bool {
    guard usable, let action = preferences.scenes?.gestures[name] else { return false }
    switch action {
    case "play": music.refresh(.toggle)
    case "next": music.refresh(.next)
    case "previous": music.refresh(.previous)
    case "louder", "softer":
      if !IslandVolume.adjust(action == "louder" ? 0.04 : -0.04) { notify("当前设备不支持调节音量") }
    case "collapse": move(.rest)
    case "expand": move(.home)
    default:
      guard shortcutCatalog.contains(where: { $0.id == action }) else { return false }
      activate(action)
    }
    return true
  }
}
