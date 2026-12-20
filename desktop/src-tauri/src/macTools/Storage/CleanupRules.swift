import Foundation

enum MacCleanupArea: String, CaseIterable, Identifiable {
  case cache = "应用缓存", log = "运行日志", chat = "聊天缓存", development = "开发工具"
  case downloads = "下载的安装包", otherDownloads = "其他下载文件", trash = "废纸篓占用", simulators = "模拟器占用"
  case backup = "设备备份", system = "系统缓存"
  var id: String { rawValue }
  static let defaults: Set<Self> = [.cache, .log, .development]
  var summary: String {
    switch self {
    case .cache: return "用户缓存、浏览器缓存和设计软件缓存"
    case .log: return "当前用户的应用日志和崩溃记录"
    case .chat: return "仅检查微信、QQ 和企业微信指定的缓存目录，保留聊天附件与消息"
    case .development: return "Xcode 构建缓存、设备支持、归档和模拟器缓存"
    case .downloads: return "仅列出下载目录顶层的 dmg、pkg 和安装镜像"
    case .otherDownloads: return "列出下载目录顶层的普通文件，可能是唯一副本，不会自动勾选"
    case .trash: return "查看本机废纸篓的占用，仅在访达中处理"
    case .simulators: return "仅统计模拟器设备和运行时，请使用 Xcode 管理"
    case .backup: return "本地 iPhone、iPad 备份与已下载的设备更新，需逐项确认"
    case .system: return "本机可访问的共享缓存和诊断日志，不请求管理员权限"
    }
  }
}

struct MacCleanupRules {
  let home: URL
  let shared: URL
  let running: Set<String>

  init(home: URL = FileManager.default.homeDirectoryForCurrentUser,
       shared: URL = URL(fileURLWithPath: "/Library"), running: Set<String>) {
    self.home = home.resolvingSymlinksInPath()
    self.shared = shared.resolvingSymlinksInPath()
    self.running = running
  }

  func scan(_ areas: Set<MacCleanupArea>, job: MacScanJob) throws -> MacScanReport {
    var results = [MacItem]()
    var managed = [MacManagedComponent]()
    let library = home.appendingPathComponent("Library")
    let cacheOwners = MacBrowserRules.definitions
    let chat = ["com.tencent.xinWeChat": "微信", "com.tencent.qq": "QQ", "com.tencent.WeWorkMac": "企业微信"]
    let xcode: Set<String> = ["com.apple.dt.Xcode", "com.apple.iphonesimulator"]
    let selfID = Bundle.main.bundleIdentifier ?? ""
    var seen = Set<String>()

    func add(_ url: URL, _ area: MacCleanupArea, _ description: String, owners: Set<String> = [], caution: Bool = false) throws {
      try job.tick()
      guard seen.insert(url.path).inserted else { return }
      let active = !running.isDisjoint(with: owners)
      let review = caution || active
      if let row = try MacFileSafety.candidate(url, group: area.rawValue,
        detail: active ? "使用中 · 请先退出相关应用" : description, job: job,
        cautious: review, blockedBy: owners, suggested: !review), row.bytes > 0 { results.append(row) }
    }
    func items(_ path: URL) -> [URL] {
      guard let entry = MacFileMark.read(path) else {
        if errno != ENOENT { job.progress.skip("路径未获授权") }
        return []
      }
      guard entry.directory, !entry.placeholder, MacFileSafety.canonical(path),
        let names = try? FileManager.default.contentsOfDirectory(atPath: path.path) else {
        job.progress.skip("目录无法访问或为链接")
        return []
      }
      return names.filter { !$0.hasPrefix(".") }.map { path.appendingPathComponent($0, isDirectory: false) }
    }
    func reference(_ folder: URL, _ title: String) throws {
      guard let meta = MacFileMark.read(folder), meta.directory, MacFileSafety.canonical(folder) else {
        if errno == EPERM || errno == EACCES { job.progress.skip(title + " · 无权读取") }
        return
      }
      do {
        let measured = try MacFileSafety.measure(folder, root: meta, job: job)
        managed.append(.init(url: folder, title: title + " · " + MacUnits.size(measured.allocated)))
      } catch is CancellationError { throw CancellationError() }
      catch { job.progress.skip(title + " · 无法完整统计，请在原应用查看") }
    }
    for area in MacCleanupArea.allCases where areas.contains(area) {
      job.progress.stage = "分析" + area.rawValue
      switch area {
      case .cache, .log:
        let cache = area == .cache
        for entry in items(library.appendingPathComponent(cache ? "Caches" : "Logs")) {
          let key = entry.lastPathComponent
          if key == selfID || key == "CloudKit" || key == "com.apple.CloudDocs" || key.hasPrefix("cn.tboxos.") { continue }
          if chat[key] != nil || (cache && cacheOwners.contains(where: { $0.cacheRoot.hasPrefix(key + "/") })) { continue }
          let browser = cacheOwners.first { $0.cacheRoot == key || $0.bundle == key }
          let id = browser?.bundle ?? key
          let detail = cache ? (browser.map { $0.name + " · 网页缓存" } ?? "可重新生成，首次打开可能稍慢") : "历史运行与诊断日志"
          let trusted = browser != nil || MacInstalledApp.allowedID(key)
          try add(entry, area, detail, owners: [id], caution: !trusted || !cache)
        }
        if cache {
          for browser in cacheOwners {
            try add(library.appendingPathComponent("Caches/" + browser.cacheRoot), area,
              browser.name + " · 网页缓存", owners: [browser.bundle])
            for profile in MacBrowserRules.profiles(browser, library: library) {
              for component in ["Cache", "Code Cache", "GPUCache", "ShaderCache"] {
                try add(profile.appendingPathComponent(component), area, browser.name + " · " + component, owners: [browser.bundle])
              }
            }
          }
          for (id, name) in [("com.bohemiancoding.sketch3", "Sketch"), ("com.figma.Desktop", "Figma"), ("com.apple.mail", "邮件")] {
            try add(library.appendingPathComponent("Containers/\(id)/Data/Library/Caches"), area,
              name + " · 本地缓存", owners: [id], caution: true)
          }
        }
      case .chat:
        for (id, name) in chat {
          for prefix in ["Caches/" + id, "Containers/\(id)/Data/Library/Caches", "Containers/\(id)/Data/Library/Logs"] {
            try add(library.appendingPathComponent(prefix), area, name + " · 仅缓存与日志", owners: [id], caution: true)
          }
        }
      case .development:
        for (path, title, caution) in [
          ("Developer/Xcode/DerivedData", "构建缓存 · 下次构建需重新编译", false),
          ("Developer/Xcode/iOS DeviceSupport", "设备调试支持 · 连接设备时可能重建", true),
          ("Developer/Xcode/Archives", "发布归档 · 可能包含唯一的签名产物及调试符号", true),
          ("Developer/CoreSimulator/Caches", "模拟器缓存 · 不包含设备数据", true),
          ("Developer/Xcode/DocumentationCache", "文档索引和浏览缓存", false),
        ] {
          for entry in items(library.appendingPathComponent(path)) {
            try add(entry, area, title, owners: xcode, caution: caution)
          }
        }
      case .trash:
        try reference(home.appendingPathComponent(".Trash"), "本机废纸篓")
      case .simulators:
        try reference(library.appendingPathComponent("Developer/CoreSimulator/Devices"), "模拟器设备与数据")
        try reference(shared.appendingPathComponent("Developer/CoreSimulator/Images"), "模拟器映像")
        try reference(shared.appendingPathComponent("Developer/CoreSimulator/Profiles/Runtimes"), "模拟器运行时")
      case .otherDownloads:
        for entry in items(home.appendingPathComponent("Downloads")) where MacStorageScan.Kind.of(entry) != .installer {
          guard let mark = MacFileMark.read(entry), mark.isFile,
            !["download", "part", "crdownload", "icloud"].contains(entry.pathExtension.lowercased()) else { continue }
          try add(entry, area, "个人下载文件 · 可能是唯一副本", caution: true)
        }
      case .downloads:
        for entry in items(home.appendingPathComponent("Downloads")) where MacStorageScan.Kind.of(entry) == .installer {
          try add(entry, area, "安装包或磁盘镜像 · 核对后再处理", caution: true)
        }
      case .backup:
        for path in ["Application Support/MobileSync/Backup", "iTunes/iPhone Software Updates", "iTunes/iPad Software Updates"] {
          for entry in items(library.appendingPathComponent(path)) {
            try add(entry, area, path.contains("Backup") ? "本地设备备份 · 移除后可能无法还原" : "设备更新包", caution: true)
          }
        }
      case .system:
        try add(home.appendingPathComponent("Pictures/iPod Photo Cache"), area,
          "旧版设备照片同步缓存 · 需要时会重建", caution: true)
        for name in ["Caches", "Logs/DiagnosticReports"] {
          for entry in items(shared.appendingPathComponent(name)) {
            if entry.lastPathComponent.hasPrefix("com.apple.") || !FileManager.default.isDeletableFile(atPath: entry.path) {
              job.progress.skip("受系统保护的共享目录")
              continue
            }
            try add(entry, area, "共享目录 · 可能影响其他本机用户", caution: true)
          }
        }
      }
    }
    return MacScanReport(items: results.sorted { $0.bytes > $1.bytes }, progress: job.progress, managed: managed)
  }
}

