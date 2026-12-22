import Foundation

/// Built-in macOS extensions. Opening a destination is the only command the
/// launcher can send. File selection, measurements and confirmations stay native.
enum MacTool: String, CaseIterable, Identifiable {
  case monitor, network, hardware
  case space, large, duplicates, photos
  case clean, applications, startup, finder
  case privacy, protection, permissions

  var id: String { "machine:" + rawValue }
  var provider: String { "@" + rawValue }

  init?(command: String) {
    guard command.hasPrefix("machine:") else { return nil }
    self.init(rawValue: String(command.dropFirst(8)))
  }

  var info: (title: String, icon: String, aliases: [String]) {
    switch self {
    case .monitor: return ("系统监控", "waveform.path.ecg", ["性能监控","内存","释放内存","清理内存","内存排行","进程","CPU","GPU","风扇","温度","活动监视","memory","monitor"])
    case .network: return ("网络检测", "arrow.up.arrow.down", ["网速","网络测速","网络速度","流量","测速","network"])
    case .hardware: return ("硬件信息", "cpu", ["电池","循环次数","电池健康","显卡","芯片","机型","hardware"])
    case .space: return ("空间分析", "internaldrive", ["空间管理","磁盘分析","磁盘","可用空间","空间占用","disk"])
    case .large: return ("大文件", "doc.on.doc", ["清理大文件","大文件清理","large"])
    case .duplicates: return ("重复文件", "square.on.square", ["文件去重","重复文件清理","去重","duplicates"])
    case .photos: return ("相似照片", "photo.on.rectangle", ["相似图片","图片去重","照片清理","相册","photos"])
    case .clean: return ("智能清理", "sparkles", ["垃圾清理","清理垃圾","清理缓存","系统清理","Xcode 清理","应用缓存","clean"])
    case .applications: return ("应用管理", "square.grid.2x2", ["卸载","应用卸载","残留","软件卸载","uninstall"])
    case .startup: return ("启动项", "power", ["开机启动","启动项管理","后台服务","登录项","自启动","startup"])
    case .finder: return ("访达右键", "cursorarrow.click.2", ["压缩图片","图片压缩","压缩 PNG","压缩 JPEG","右键","右键菜单","新建文件","剪切","粘贴","压缩","压缩文件","打包","打包 ZIP","干净 ZIP","解压","解压 ZIP","ZIP","Finder 右键","Finder Sync"])
    case .privacy: return ("浏览器隐私", "globe", ["浏览器清理","隐私清理","浏览记录","Cookie","清理历史记录"])
    case .permissions: return ("系统权限", "lock.shield", ["权限","权限管理","磁盘权限","完全磁盘访问权限","全盘访问","磁盘全权限","文件与文件夹","文件权限","授权","permissions"])
    case .protection: return ("隐私保护", "hand.raised", ["摄像头","麦克风","设备保护","隐私记录","privacy"])
    }
  }

  static let sections: [(title: String, entries: [Self])] = [
    ("实时状态", [.monitor, .network, .hardware]),
    ("空间管理", [.space, .large, .duplicates, .photos, .clean]),
    ("应用管理", [.applications, .startup, .finder]),
    ("隐私保护", [.permissions, .privacy, .protection]),
  ]

  var showsPreview: Bool { self == .monitor || self == .network || self == .hardware || self == .space }

  func matches(_ query: String) -> Bool {
    ([info.title] + info.aliases).contains { $0.caseInsensitiveCompare(query) == .orderedSame }
  }

  static func reserved(_ query: String) -> Bool { allCases.contains { $0.matches(query) } }

  static var commands: [[String: Any]] {
    allCases.map { tool in
      var value: [String: Any] = ["id": tool.id, "title": tool.info.title, "nativeMenu": true]
      if tool == .monitor {
        value["nativePanel"] = MacGauge.allCases.map { field in
          ["metric": field.rawValue, "label": field.display.0, "example": field.display.1, "preferred": field == .network] as [String: Any]
        }
      }
      return value
    }
  }
}

