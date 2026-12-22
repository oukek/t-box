import AppKit

struct FinderIssue: LocalizedError {
  let message: String
  let denied: Bool
  init(_ message: String, denied: Bool = false) { self.message = message; self.denied = denied }
  var errorDescription: String? { message }
  static func accessDenied(_ error: Error) -> Bool {
    (error as? Self)?.denied == true || MacFileAccessIssues.denied(error)
  }
}

enum FinderFiles {
  private static func sourceMark(_ url: URL) throws -> MacFileMark? {
    do { return try MacFileMark.checked(url) }
    catch {
      if MacFileAccessIssues.denied(error) { throw error }
      return nil
    }
  }

  static func directory(_ url: URL) throws -> URL {
    guard url.isFileURL, try sourceMark(url)?.directory == true else {
      throw FinderIssue("请选择可用的文件夹，不能使用替身或链接")
    }
    return url.resolvingSymlinksInPath()
  }

  /// The final create/rename itself is exclusive. An existence check followed
  /// by a regular write can still overwrite another Finder operation.
  private static func unique(_ name: String, in folder: URL, directory: Bool,
                             perform: (URL) -> Int32) throws -> URL {
    let leaf = name as NSString
    let ext = !directory && !leaf.pathExtension.isEmpty ? "." + leaf.pathExtension : ""
    let stem = ext.isEmpty ? name : leaf.deletingPathExtension
    for n in 1...10_000 {
      let ending = (n == 1 ? "" : " \(n)") + ext
      var base = stem
      while !base.isEmpty && base.utf8.count + ending.utf8.count > 255 { base.removeLast() }
      guard !base.isEmpty else { throw FinderIssue("文件名过长，请改用较短的名称") }
      let url = folder.appendingPathComponent(base + ending, isDirectory: directory)
      let result = perform(url)
      if result == 0 { return url }
      guard result == EEXIST else {
        if result == EACCES || result == EPERM {
          throw FinderIssue("目标文件夹写入受限，请检查文件夹或磁盘权限", denied: true)
        }
        if result == ENOSPC { throw FinderIssue("磁盘可用空间不足") }
        throw FinderIssue("无法写入目标位置，请检查文件名和文件夹权限")
      }
    }
    throw FinderIssue("同名项目过多，请换一个文件名")
  }

  static func create(in folder: URL, suffix: String, name: String = "未命名") throws -> URL {
    let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
    guard FinderFormats.clean(suffix) == suffix, !name.isEmpty, ![".", ".."].contains(name),
      !name.contains(where: { "/:\0".contains($0) || $0.isNewline }),
      name.utf8.count + suffix.utf8.count < 255 else { throw FinderIssue("请检查文件名和后缀") }
    let file = name.lowercased().hasSuffix("." + suffix.lowercased()) ? name : name + "." + suffix
    return try unique(file, in: directory(folder), directory: false) { target in
      let descriptor = open(target.path, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW_ANY, 0o644)
      guard descriptor >= 0 else { return errno }
      close(descriptor)
      return 0
    }
  }

  struct Source {
    let url: URL
    let mark: MacFileMark
    init(_ url: URL) throws {
      guard url.isFileURL, url.pathComponents.count > 2, let mark = try FinderFiles.sourceMark(url),
            !mark.placeholder, mark.isFile || mark.directory else {
        throw FinderIssue("请选取已下载的文件或文件夹，暂不支持链接和磁盘")
      }
      let parent = url.deletingLastPathComponent().resolvingSymlinksInPath()
      let resolved = parent.appendingPathComponent(url.lastPathComponent, isDirectory: mark.directory)
      guard MacFileMark.read(resolved) == mark,
        mark.identity.device == MacFileMark.read(parent)?.identity.device,
        resolved.path != FileManager.default.homeDirectoryForCurrentUser.path else {
        throw FinderIssue("不能处理个人主目录、挂载点或已变化的文件")
      }
      self.url = resolved
      self.mark = mark
    }
  }

  struct Transfer {
    let sources: [Source]
    let move: Bool
    let boardChange: Int

    func perform(to target: URL, copyOnly: Bool = false) throws -> [URL] {
      let folder = try FinderFiles.directory(target)
      let moving = move && !copyOnly
      let destination = try FinderFiles.sourceMark(folder)?.identity
      guard !sources.isEmpty, let destination else { throw FinderIssue("没有可粘贴的文件") }
      // Preflight the entire selection before moving the first item.
      let folders = Set(sources.filter { $0.mark.directory }.map { $0.mark.identity })
      for source in sources {
        try Task.checkCancellation()
        guard try FinderFiles.sourceMark(source.url) == source.mark else { throw FinderIssue("源文件已变化，请重新选择") }
        if !folders.isEmpty {
          var parent = source.url.deletingLastPathComponent()
          while parent.path != "/" {
            if let id = MacFileMark.read(parent)?.identity, folders.contains(id) {
              throw FinderIssue("不能同时粘贴文件夹和其中的项目，请只选择外层文件夹")
            }
            parent.deleteLastPathComponent()
          }
        }
        if moving && source.mark.identity.device != destination.device { throw CrossVolume() }
        if moving && MacFileMark.read(source.url.deletingLastPathComponent())?.identity == destination {
          throw FinderIssue("项目已在此文件夹中")
        }
        if source.mark.directory {
          var parent = folder
          while parent.path != "/" {
            guard MacFileMark.read(parent)?.identity != source.mark.identity else {
              throw FinderIssue("不能将文件夹粘贴到自身或其子目录")
            }
            parent.deleteLastPathComponent()
          }
        }
      }
      let fm = FileManager.default
      var results = [URL]()
      for source in sources {
        do {
          try Task.checkCancellation()
          guard try FinderFiles.sourceMark(source.url) == source.mark, try FinderFiles.sourceMark(folder)?.identity == destination else {
            throw FinderIssue("文件或目标位置已变化，请重新选择")
          }
          var ready = source.url
          var staging: URL?
          defer { if let staging { try? fm.removeItem(at: staging) } }
          if !moving {
            let temp = folder.appendingPathComponent(".ark-copy-" + UUID().uuidString, isDirectory: true)
            try fm.createDirectory(at: temp, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
            staging = temp
            ready = temp.appendingPathComponent(source.url.lastPathComponent, isDirectory: source.mark.directory)
            try fm.copyItem(at: source.url, to: ready)
            try Task.checkCancellation()
            guard try FinderFiles.sourceMark(source.url) == source.mark else { throw FinderIssue("复制期间源文件已变化") }
          }
          let output = try unique(source.url.lastPathComponent, in: folder, directory: source.mark.directory) { url in
            if moving && MacFileMark.read(source.url) != source.mark { return ESTALE }
            return renamex_np(ready.path, url.path, UInt32(RENAME_EXCL)) == 0 ? 0 : errno
          }
          results.append(output)
        } catch {
          if !results.isEmpty { throw Partial(completed: results, total: sources.count, denied: FinderIssue.accessDenied(error)) }
          throw error
        }
      }
      return results
    }
  }

  struct CrossVolume: Error {}
  struct Partial: Error {
    let completed: [URL]
    let total: Int
    let denied: Bool
  }
}

/// A file URL on the general pasteboard is a copy. Only an exact, live,
/// locally issued cut ticket can ever authorize a move.
@MainActor
final class FinderClipboard {
  private let board: NSPasteboard
  private let marker = NSPasteboard.PasteboardType("cn.tboxos.ark.finder-cut")
  private var ticket: (id: String, plan: FinderFiles.Transfer)?

  init(board: NSPasteboard = .general) { self.board = board }

  func cut(_ urls: [URL]) throws {
    let sources = try urls.map(FinderFiles.Source.init)
    guard !sources.isEmpty, sources.count <= 1024, Set(sources.map { $0.url.path }).count == sources.count else {
      throw FinderIssue("请重新选择要剪切的文件")
    }
    guard !sources.contains(where: { $0.mark.directory && MacFileSafety.isReservedHomeFolder($0.url) }) else {
      throw FinderIssue("个人目录中的系统文件夹不能整体剪切，请选择其中的项目")
    }
    let id = UUID().uuidString
    let items = sources.map { source in
      let item = NSPasteboardItem()
      item.setString(source.url.absoluteString, forType: .fileURL)
      item.setString(id, forType: marker)
      item.setString("", forType: .init("org.nspasteboard.TransientType"))
      return item
    }
    ticket = nil
    board.prepareForNewContents(with: .currentHostOnly)
    guard board.writeObjects(items) else { throw FinderIssue("无法写入系统剪贴板") }
    ticket = (id, FinderFiles.Transfer(sources: sources, move: true, boardChange: board.changeCount))
  }

  func current() throws -> FinderFiles.Transfer {
    let revision = board.changeCount
    if let ticket, ticket.plan.boardChange == revision, board.string(forType: marker) == ticket.id {
      return ticket.plan
    }
    ticket = nil
    guard board.availableType(from: [marker]) == nil else { throw FinderIssue("这次剪切已失效，请重新剪切") }
    guard let urls = board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL],
      !urls.isEmpty, urls.count <= 1024, revision == board.changeCount else {
      throw FinderIssue("剪贴板中没有可粘贴的文件，请先复制或剪切")
    }
    return try .init(sources: urls.map(FinderFiles.Source.init), move: false, boardChange: revision)
  }

  func finish(_ transfer: FinderFiles.Transfer) {
    guard transfer.move, transfer.boardChange == ticket?.plan.boardChange else { return }
    reset()
  }

  func reset() {
    if let ticket, board.changeCount == ticket.plan.boardChange, board.string(forType: marker) == ticket.id {
      board.prepareForNewContents(with: .currentHostOnly)
    }
    ticket = nil
  }
}
