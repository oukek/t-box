import Foundation
import Darwin

/// Full Disk Access has no public boolean query. Probe a protected directory
/// without enumerating it. An inconclusive result must not be shown as granted.
enum MacDiskAccess: Equatable {
  case available, restricted, unknown

  static func probe(home: URL = FileManager.default.homeDirectoryForCurrentUser) -> Self {
    let folder = home.appendingPathComponent(".Trash", isDirectory: true)
    let fd = open(folder.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK)
    guard fd >= 0 else { return errno == EACCES || errno == EPERM ? .restricted : .unknown }
    close(fd)
    return .available
  }
}

/// A bounded, session-only summary. Paths never leave the native tool window.
struct MacFileAccessIssues {
  private(set) var count = 0
  private(set) var examples = [String]()
  private(set) var needsDisk = false
  private(set) var needsFolders = false
  private(set) var needsAppManagement = false
  enum Denial { case filesystem, policy }

  /// EACCES is typically ownership, mode or ACL. Even EPERM is only a hint
  /// to check the specific location, never proof a system switch is off.
  static func denial(_ error: Error) -> Denial? {
    var cause: NSError? = error as NSError
    var reported: Denial?
    for _ in 0..<5 {
      guard let current = cause else { break }
      if current.domain == NSPOSIXErrorDomain {
        if current.code == EACCES { return .filesystem }
        if current.code == EPERM { return .policy }
        return nil
      }
      if current.domain == NSCocoaErrorDomain &&
        (current.code == NSFileReadNoPermissionError || current.code == NSFileWriteNoPermissionError) { reported = .policy }
      cause = current.userInfo[NSUnderlyingErrorKey] as? NSError
    }
    return reported
  }

  static func denied(_ error: Error) -> Bool { denial(error) != nil }

  static func target(_ url: URL, home: URL = FileManager.default.homeDirectoryForCurrentUser,
                     modifyingApp: Bool = false) -> MacSettings.Pane? {
    let path = url.standardizedFileURL.path
    if #available(macOS 13, *), modifyingApp && url.pathExtension.lowercased() == "app" &&
        (path.hasPrefix("/Applications/") || path.hasPrefix(home.path + "/Applications/")) { return .appManagement }
    if path.hasPrefix("/Volumes/") { return .files }
    guard path == home.path || path.hasPrefix(home.path + "/") else {
      return path == "/" ? .disk : nil
    }
    let first = path.dropFirst(home.path.count + 1).prefix(while: { $0 != "/" })
    if ["Documents", "Downloads", "Desktop"].contains(String(first)) ||
       path.hasPrefix(home.path + "/Library/Mobile Documents/") { return .files }
    if first == "Library" || first == ".Trash" || path == home.path { return .disk }
    return nil
  }

  mutating func add(_ url: URL, denial: Denial, modifyingApp: Bool = false) {
    count += 1
    switch denial == .policy ? Self.target(url, modifyingApp: modifyingApp) : nil {
    case .appManagement: needsAppManagement = true
    case .disk: needsDisk = true
    case .files: needsFolders = true
    default: break
    }
    if examples.count < 5 {
      let path = (url.path as NSString).abbreviatingWithTildeInPath
      if !examples.contains(path) { examples.append(path) }
    }
  }

  var panes: [MacSettings.Pane] {
    var values = [MacSettings.Pane]()
    if needsAppManagement { values.append(.appManagement) }
    if needsDisk { values.append(.disk) }
    if needsFolders { values.append(.files) }
    return values
  }

  var details: [String] {
    guard count > 0 else { return [] }
    return ["\(count) 项访问受限。"] + guidance
  }

  var guidance: [String] {
    guard count > 0 else { return [] }
    var lines = [String]()
    if needsAppManagement { lines.append("若移除应用程序时受限，请检查「App 管理」及应用程序目录的写入权限。") }
    if needsDisk { lines.append("有受保护的位置未能读取。已允许访问时无需重复添加方舟，请核对具体路径。") }
    if needsFolders { lines.append("可在「文件与文件夹」中允许所选目录或磁盘，也可以重新选择文件夹。") }
    lines.append("文件所有权、目录的读写权限或系统保护也会限制访问。")
    return lines + examples.map { "· " + $0 }
  }
}

extension MacScanProgress {
  var incomplete: Bool { limited || skipped > 0 }

  var summary: String {
    var parts = [String]()
    if access.count > 0 { parts.append("\(access.count) 项访问受限") }
    if skipped > access.count { parts.append("跳过 \(skipped - access.count) 项") }
    if limited { parts.append("已到扫描上限") }
    return parts.joined(separator: " · ")
  }

  var reasons: [String] {
    access.guidance + issues + (limited ? ["请缩小扫描范围，分批检查文件夹。"] : [])
  }

  mutating func skip(_ error: Error, at url: URL, otherwise reason: String) {
    if let denial = MacFileAccessIssues.denial(error) {
      skipped += 1
      access.add(((error as NSError).userInfo[NSFilePathErrorKey] as? String).map { URL(fileURLWithPath: $0) } ?? url, denial: denial)
    } else { skip(reason) }
  }
}

extension MacScanJob {
  func metadata(_ url: URL, missing: String? = nil) -> MacFileMark? {
    do { return try MacFileMark.checked(url) }
    catch {
      let cause = error as NSError
      if missing != nil || cause.domain != NSPOSIXErrorDomain || (cause.code != ENOENT && cause.code != ENOTDIR) {
        progress.skip(error, at: url, otherwise: missing ?? "部分路径已变化或不可用")
      }
      return nil
    }
  }
}
