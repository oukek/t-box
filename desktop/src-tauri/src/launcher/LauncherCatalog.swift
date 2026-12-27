import AppKit

struct LauncherItem: Identifiable {
  static let host = LauncherItem(id: "host:show", title: "打开方舟", subtitle: "方舟主窗口", target: .host,
                                 aliases: ["方舟", "T方舟", "T Ark", "Ark", "主窗口"], pinned: true)

  @available(macOS 12, *)
  @MainActor static let clipboard = LauncherItem(id: "host:clipboard", title: "剪贴板历史", subtitle: "内置插件 · 文字与图片",
    target: .clipboard, aliases: ClipboardHistory.keywords)

  enum Target {
    case host
    case clipboard
    case workspace(String)
    case draft(String, String)
    case content(String)
    case copy(String)
    case plugin(String)
    case application(URL, String)
  }

  let id: String
  let title: String
  let subtitle: String
  let target: Target
  let icon: String?
  let pinned: Bool
  let input: LauncherInput?
  /// An opaque, scoped panel registration or the selected plugin's launch ID.
  let previewId: String?
  private let terms: [String]
  var applicationID: String? {
    guard id.hasPrefix("action:") || id.hasPrefix("app:") else { return nil }
    return id.split(separator: ":").dropFirst().first.map(String.init)
  }

  init(id: String, title: String, subtitle: String, target: Target,
       aliases: [String] = [], icon: String? = nil, pinned: Bool = false, input: LauncherInput? = nil,
       previewId: String? = nil) {
    self.id = id
    self.title = title
    self.subtitle = subtitle
    self.target = target
    self.icon = icon
    self.pinned = pinned
    self.input = input
    self.previewId = previewId
    var names = [title]
    for alias in aliases where !names.contains(alias) { names.append(alias) }
    let transliterations = names.compactMap { name in
      name.unicodeScalars.contains(where: { $0.value > 127 }) ? name.applyingTransform(.toLatin, reverse: false) : nil
    }
    names += transliterations
    terms = names.flatMap { name in
      let words = Self.fold(name).split(whereSeparator: { !$0.isLetter && !$0.isNumber })
      let initials = String(words.compactMap(\.first))
      return [words.joined(), initials.count > 1 ? initials : ""]
    }.filter { !$0.isEmpty }
  }

  private static func fold(_ text: String) -> String {
    text.folding(options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive], locale: .current).lowercased()
  }

  func sameApplication(as other: Self) -> Bool {
    guard case .application(let url, _) = target, case .application(let next, _) = other.target else { return false }
    return id == other.id && url == next && title == other.title && terms == other.terms
  }

  private func score(_ query: String) -> Int {
    var best = 0
    for (i, name) in terms.enumerated() {
      let rank: Int
      if name == query { rank = 500 }
      else if name.hasPrefix(query) { rank = 400 }
      else if name.contains(query) { rank = 300 }
      else {
        guard query.count >= 2 else { continue }
        var remaining = query[...]
        for character in name where character == remaining.first {
          remaining.removeFirst()
          if remaining.isEmpty { break }
        }
        guard remaining.isEmpty else { continue }
        rank = 100
      }
      best = max(best, rank - min(50, name.count) + (i == 0 ? 30 : 0))
    }
    return best
  }

  static func search(_ text: String, in items: [Self], recent: [String]) -> [Self] {
    guard text.utf8.count <= 1024 else { return [] }
    let query = fold(text).filter { $0.isLetter || $0.isNumber }
    if query.isEmpty && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return [] }
    let ranked = items.enumerated().compactMap { index, item -> (Int, Int, Self)? in
      let boost = recent.firstIndex(of: item.id).map { 20 - $0 } ?? 0
      let match = query.isEmpty ? 1 : item.score(query)
      guard match > 0 else { return nil }
      // A same-named local app stays in the list, even if the built-in
      // preview takes the first slot for an exact match.
      let preview = item.previewId != nil && match >= 450 ? 56 : 0
      let tool = CaptureShortcut(rawValue: item.id)
      let systemMatch = MacTool(command: item.id)?.matches(text.trimmingCharacters(in: .whitespacesAndNewlines)) == true
      let exact = systemMatch || (tool.map { ([ $0.info.title ] + $0.info.aliases).contains {
        Self.fold($0) == Self.fold(text.trimmingCharacters(in: .whitespacesAndNewlines))
      } } ?? false)
      return (match + preview + boost + (item.pinned ? 2 : 0) + (exact ? 160 : 0), index, item)
    }.sorted { a, b in a.0 == b.0 ? a.1 < b.1 : a.0 > b.0 }
    return ranked.prefix(60).map { $0.2 }
  }
}

// No shell commands, remote lookups or URLs supplied by web content.
enum LocalApplications {
  // Safari may be a hidden link to the system Cryptex. Scan its applications
  // directory directly, without including hidden packages or background agents.
  private static let finder = URL(fileURLWithPath: "/System/Library/CoreServices/Finder.app", isDirectory: true)
  static let roots = ["/System/Applications", "/System/Cryptexes/App/System/Applications",
                      "/System/Library/CoreServices/Applications", "/Applications", NSHomeDirectory() + "/Applications"]
    .map { URL(fileURLWithPath: $0, isDirectory: true).resolvingSymlinksInPath().standardizedFileURL }

  private static func allowed(_ url: URL) -> Bool {
    url.pathExtension.lowercased() == "app" &&
      (url.path == finder.path || roots.contains(where: { url.path.hasPrefix($0.path + "/") })) &&
      !url.deletingLastPathComponent().pathComponents.contains(where: { $0.lowercased().hasSuffix(".app") })
  }

  static func identifier(at url: URL) -> String? {
    guard url.isFileURL, allowed(url.standardizedFileURL) else { return nil }
    let resolved = url.resolvingSymlinksInPath().standardizedFileURL
    // Bundle(url:) caches both the identifier and the executable of a
    // replaced app. Check the current manifest again, including at launch.
    guard allowed(resolved), let info = CFBundleCopyInfoDictionaryForURL(resolved as CFURL) as? [String: Any],
      let id = info["CFBundleIdentifier"] as? String, !id.isEmpty,
      let kind = info["CFBundlePackageType"] as? String,
      kind == "APPL" || (kind == "FNDR" && resolved.path == finder.path && id == "com.apple.finder"),
      info["LSBackgroundOnly"] as? Bool != true,
      hasExecutable(in: resolved, named: info["CFBundleExecutable"] as? String)
    else { return nil }
    return id
  }

  private static func hasExecutable(in app: URL, named name: String?) -> Bool {
    let fm = FileManager.default
    if let name {
      guard !name.isEmpty, name != ".", name != "..", !name.contains("/"), !name.utf8.contains(0) else { return false }
      let binary = app.appendingPathComponent("Contents/MacOS", isDirectory: true)
        .appendingPathComponent(name, isDirectory: false)
      var directory: ObjCBool = false
      if fm.fileExists(atPath: binary.path, isDirectory: &directory) {
        return !directory.boolValue && fm.isExecutableFile(atPath: binary.path)
      }
    }
    // Keep support for older, non-standard bundle layouts.
    guard let binary = Bundle(url: app)?.executableURL, name == nil || binary.lastPathComponent == name else { return false }
    return fm.isExecutableFile(atPath: binary.path)
  }

  // The host bundle may only advertise English. Ask the target bundle for
  // its own Chinese label, keeping the original file name searchable as well.
  private static func chineseName(_ url: URL) -> String? {
    guard let bundle = Bundle(url: url),
      let language = Bundle.preferredLocalizations(from: bundle.localizations, forPreferences: ["zh-Hans"]).first,
      language.hasPrefix("zh") else { return nil }
    for key in ["CFBundleDisplayName", "CFBundleName"] {
      let value: String?
      if #available(macOS 15.4, *) {
        value = bundle.localizedString(forKey: key, value: nil, table: "InfoPlist",
                                        localizations: [Locale.Language(identifier: "zh-Hans")])
      } else {
        let directory = bundle.resourceURL?.appendingPathComponent(language + ".lproj")
        value = directory.flatMap { Bundle(url: $0) }?.localizedString(forKey: key, value: nil, table: "InfoPlist")
      }
      if let value, value != key, !value.isEmpty, value.count <= 128 { return value }
    }
    return nil
  }

  static func scan() -> [LauncherItem] {
    let fm = FileManager.default
    var seen = Set<String>()
    var items: [LauncherItem] = []
    let preferChinese = Locale.preferredLanguages.first?.hasPrefix("zh-Hans") == true
    func append(_ url: URL) {
      guard let id = identifier(at: url), id != Bundle.main.bundleIdentifier, seen.insert(id).inserted else { return }
      let display = fm.displayName(atPath: url.path)
      let normal = display.lowercased().hasSuffix(".app") ? String(display.dropLast(4)) : display
      let name = url.deletingPathExtension().lastPathComponent
      let chinese = chineseName(url)
      let title = preferChinese ? chinese ?? normal : normal
      items.append(LauncherItem(id: "mac:" + id, title: title, subtitle: "本机应用",
        target: .application(url, id), aliases: [name, normal, chinese].compactMap { $0 }))
    }
    append(finder)
    for root in roots {
      guard let files = fm.enumerator(at: root, includingPropertiesForKeys: [.isApplicationKey],
        options: [.skipsHiddenFiles, .skipsPackageDescendants]) else { continue }
      for case let url as URL in files {
        guard url.pathExtension.lowercased() == "app" else { continue }
        files.skipDescendants()
        append(url)
      }
    }
    return items.sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
  }
}

extension CaptureShortcut {
  static func items(recoverable: Bool) -> [LauncherItem] {
    guard supported else { return [] }
    return allCases.filter { $0 != .recover || recoverable }.map { tool in
      LauncherItem(id: tool.rawValue, title: tool.info.title, subtitle: "方舟 · 截图与录屏",
        target: .workspace(tool.rawValue), aliases: tool.info.aliases)
    }
  }
}
