import Foundation

/// Only inspect paths and metadata. Never open a cookie, login, history or
/// password database. Keep encrypted credentials in the browser's own UI.
struct MacBrowserRules {
  struct Browser {
    let name: String
    let bundle: String
    let root: String
    let cacheRoot: String
    var safari: Bool { bundle == "com.apple.Safari" }
    var firefox: Bool { bundle == "org.mozilla.firefox" }
  }

  static let definitions = [
    Browser(name: "Safari", bundle: "com.apple.Safari", root: "Safari", cacheRoot: "com.apple.Safari"),
    Browser(name: "Chrome", bundle: "com.google.Chrome", root: "Application Support/Google/Chrome", cacheRoot: "Google/Chrome"),
    Browser(name: "Edge", bundle: "com.microsoft.edgemac", root: "Application Support/Microsoft Edge", cacheRoot: "Microsoft Edge"),
    Browser(name: "Firefox", bundle: "org.mozilla.firefox", root: "Application Support/Firefox/Profiles", cacheRoot: "Firefox"),
    Browser(name: "Opera", bundle: "com.operasoftware.Opera", root: "Application Support/com.operasoftware.Opera", cacheRoot: "com.operasoftware.Opera"),
    Browser(name: "Brave", bundle: "com.brave.Browser", root: "Application Support/BraveSoftware/Brave-Browser", cacheRoot: "BraveSoftware/Brave-Browser"),
    Browser(name: "QQ 浏览器", bundle: "com.tencent.QQBrowser", root: "Application Support/QQBrowser", cacheRoot: "QQBrowser"),
  ]
  let library: URL
  let running: Set<String>

  init(home: URL = FileManager.default.homeDirectoryForCurrentUser, running: Set<String>) {
    library = home.resolvingSymlinksInPath().appendingPathComponent("Library")
    self.running = running
  }

  static func profiles(_ browser: Browser, library: URL, job: MacScanJob) -> [URL] {
    let path = library.appendingPathComponent(browser.root)
    guard job.metadata(path)?.directory == true, MacFileSafety.canonical(path) else { return [] }
    if browser.safari || browser.bundle == "com.operasoftware.Opera" { return [path] }
    let names: [String]
    do { names = try FileManager.default.contentsOfDirectory(atPath: path.path) }
    catch { job.progress.skip(error, at: path, otherwise: browser.name + " · 资料目录读取中断"); return [] }
    return names.compactMap { name in
      guard !name.hasPrefix("."), browser.firefox || name == "Default" || name.hasPrefix("Profile ") else { return nil }
      let child = path.appendingPathComponent(name)
      return job.metadata(child)?.directory == true && MacFileSafety.canonical(child) ? child : nil
    }
  }

  func scan(job: MacScanJob) throws -> MacScanReport {
    var result = MacScanReport()
    for browser in Self.definitions {
      try job.tick()
      job.progress.stage = "检查 " + browser.name
      if browser.safari {
        // The legacy cookie store in ~/Library/Cookies can be shared by multiple apps.
        let cookies = library.appendingPathComponent("Containers/com.apple.Safari/Data/Library/Cookies/Cookies.binarycookies")
        if let cookie = try MacFileSafety.candidate(cookies, group: browser.name,
          detail: "Cookie · 清理后网站可能需要重新登录", job: job, cautious: true, blockedBy: [browser.bundle]) {
          result.items.append(cookie)
        }
      }
      let profiles = Self.profiles(browser, library: library, job: job)
      for profile in profiles {
        let paths: [(String, String, Bool)]
        if browser.safari {
          paths = [("History.db", "浏览历史", true), ("Downloads.plist", "下载历史", false),
            ("LastSession.plist","上次会话", false), ("LocalStorage", "站点本地存储", false)]
        } else if browser.firefox {
          // places.sqlite also contains bookmarks. Leave it intact.
          paths = [("cookies.sqlite", "Cookie", true), ("formhistory.sqlite", "表单记录", true),
            ("sessionstore-backups", "上次会话", false), ("storage/default", "站点本地存储", false)]
        } else {
          paths = [("History", "浏览与下载历史", true), ("Cookies", "Cookie", true), ("Network/Cookies", "Cookie", true),
            ("Sessions", "上次会话", false), ("Local Storage", "站点本地存储", false), ("Session Storage", "会话存储", false),
            ("IndexedDB", "离线网站数据", false)]
        }
        for (leaf, kind, database) in paths {
          let path = profile.appendingPathComponent(leaf)
          if database && Self.hasJournals(path) {
            job.progress.skip(browser.name + " · 数据库仍有日志，退出后重试")
            continue
          }
          let title = running.contains(browser.bundle) ? "使用中，请先退出" : kind
          if var item = try MacFileSafety.candidate(path, group: browser.name,
            detail: title + " · " + profile.lastPathComponent, job: job, cautious: true, blockedBy: [browser.bundle]) {
            item.database = database
            result.items.append(item)
          }
        }
      }
    }
    result.progress = job.progress
    return result
  }

  static func hasJournals(_ url: URL) -> Bool {
    ["-wal", "-shm", "-journal"].contains { MacFileMark.read(URL(fileURLWithPath: url.path + $0)) != nil }
  }
}

