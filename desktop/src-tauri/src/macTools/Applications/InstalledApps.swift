import AppKit
import CoreServices

struct MacInstalledApp: Identifiable {
  let url: URL
  let name: String
  let bundle: String
  let version: String?
  let lastUsed: Date?
  let bytes: Int64?
  let uninstaller: URL?
  let mark: MacFileMark
  var id: String { url.path }

  static func allowedID(_ value: String) -> Bool {
    let lower = value.lowercased()
    return MacSystemQuery.validLabel(value) && value.split(separator: ".").count >= 2 &&
      lower != "com.apple" && !lower.hasPrefix("cn.tboxos.") && lower != Bundle.main.bundleIdentifier?.lowercased()
  }

  static func read(_ path: URL, measure: Bool = false, job: MacScanJob? = nil) -> Self? {
    guard path.pathExtension.caseInsensitiveCompare("app") == .orderedSame,
      let mark = MacFileMark.read(path), mark.directory, !mark.placeholder, MacFileSafety.canonical(path),
      path.path != Bundle.main.bundleURL.path, !path.deletingLastPathComponent().pathComponents.contains(where: { $0.hasSuffix(".app") }),
      let dict = CFBundleCopyInfoDictionaryForURL(path as CFURL) as? [String: Any],
      let id = dict["CFBundleIdentifier"] as? String, allowedID(id),
      dict["CFBundlePackageType"] as? String == "APPL" else { return nil }
    let meta = MDItemCreateWithURL(nil, path as CFURL)
    let date = meta.flatMap { MDItemCopyAttribute($0, kMDItemLastUsedDate) as? Date }
    var bytes = meta.flatMap { (MDItemCopyAttribute($0, kMDItemFSSize) as? NSNumber)?.int64Value }
    if measure, (bytes ?? 0) <= 4096, let job {
      bytes = try? MacFileSafety.measure(path, root: mark, job: job).bytes
    }
    let directory = path.appendingPathComponent("Contents/Resources")
    let remover = ["Uninstall.app", "Uninstaller.app", "卸载.app"].map { directory.appendingPathComponent($0) }
      .first { MacFileMark.read($0)?.directory == true && MacFileSafety.canonical($0) }
    return .init(url: path, name: path.deletingPathExtension().lastPathComponent, bundle: id,
      version: dict["CFBundleShortVersionString"] as? String, lastUsed: date,
      bytes: bytes, uninstaller: remover, mark: mark)
  }
}

struct MacUninstallRules {
  let home: URL
  let applicationRoots: [URL]
  let shared: URL
  init(home: URL = FileManager.default.homeDirectoryForCurrentUser, roots: [URL]? = nil, shared: URL = URL(fileURLWithPath: "/Library")) {
    self.shared = shared
    self.home = home.resolvingSymlinksInPath()
    self.applicationRoots = roots ?? [URL(fileURLWithPath: "/Applications", isDirectory: true), home.appendingPathComponent("Applications")]
  }

  func list(job: MacScanJob) throws -> [MacInstalledApp] {
    var results = [MacInstalledApp]()
    job.progress.stage = "读取第三方应用"
    for root in applicationRoots {
      guard let dir = FileManager.default.enumerator(at: root, includingPropertiesForKeys: [],
        options: [.skipsHiddenFiles, .skipsPackageDescendants], errorHandler: { _, _ in
          job.progress.skip("部分应用目录不可读")
          return true
        }) else { continue }
      for case let url as URL in dir {
        try job.tick(visit: true)
        if dir.level > 3 { dir.skipDescendants(); continue }
        guard url.pathExtension.lowercased() == "app" else { continue }
        dir.skipDescendants()
        if let app = MacInstalledApp.read(url, measure: true, job: job) { results.append(app) }
      }
    }
    return results.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
  }

  func scan(_ apps: [MacInstalledApp], residual: Bool = false, job: MacScanJob) throws -> MacScanReport {
    let library = home.appendingPathComponent("Library", isDirectory: true)
    var result = MacScanReport()
    var seen = Set<String>()
    for app in apps {
      try job.tick()
      guard MacInstalledApp.allowedID(app.bundle) else { continue }
      job.progress.stage = "查找 " + app.name + " 的关联文件"
      let owners: Set<String> = [app.bundle]
      if residual {
        guard MacFileSafety.inside(app.url, root: home.appendingPathComponent(".Trash")),
          MacFileMark.read(app.url) == app.mark, MacInstalledApp.read(app.url)?.bundle == app.bundle else { throw MacReviewError.changed }
      } else {
        guard applicationRoots.contains(where: { MacFileSafety.inside(app.url, root: $0) }),
          app.mark == MacFileMark.read(app.url), MacInstalledApp.read(app.url)?.bundle == app.bundle else { throw MacReviewError.changed }
        if let binary = try MacFileSafety.candidate(app.url, group: app.name, detail: "应用程序", job: job,
          blockedBy: owners, suggested: true), seen.insert(app.id).inserted {
          result.items.append(binary)
        }
      }
      for component in MacManagedComponent.references(for: app, shared: shared) where seen.insert(component.id).inserted {
        result.managed.append(component)
      }
      // Only exact bundle-identifier paths. In particular, prefix matching a
      // vendor or inferring shared Group Containers can damage unrelated apps.
      for (path, type, caution) in [
        ("Caches/\(app.bundle)", "应用缓存", false),
        ("Logs/\(app.bundle)", "应用日志", false),
        ("Preferences/\(app.bundle).plist", "偏好设置", true),
        ("Saved Application State/\(app.bundle).savedState", "窗口状态", true),
        ("Application Support/\(app.bundle)", "应用支持文件和本地数据", true),
        ("Containers/\(app.bundle)", "应用容器 · 可能包含未同步资料", true),
        ("HTTPStorages/\(app.bundle)", "网络数据", true),
        ("WebKit/\(app.bundle)", "网页数据", true),
        ("LaunchAgents/\(app.bundle).plist", "当前用户的后台启动项", true),
      ] {
        let url = library.appendingPathComponent(path)
        guard seen.insert(url.path).inserted else { continue }
        if var item = try MacFileSafety.candidate(url, group: app.name, detail: type, job: job,
          cautious: caution, blockedBy: owners) {
          item.association = MacAppAssociation(app: app, residual: residual)
          result.items.append(item)
        }
      }
    }
    result.progress = job.progress
    return result
  }
}

