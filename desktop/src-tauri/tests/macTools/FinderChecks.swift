import AppKit
import FinderSync

extension MacToolChecks {
  @MainActor static func finder() async throws {
    let root = try fixture()
    defer { try? FileManager.default.removeItem(at: root) }
    let desktop = root.appendingPathComponent("收件箱", isDirectory: true)
    let destination = root.appendingPathComponent("目标", isDirectory: true)
    let source = desktop.appendingPathComponent("账单.txt", isDirectory: false)
    let archive = desktop.appendingPathComponent("财务.ZIP", isDirectory: false)
    try write("payload", source)
    try write("keep", destination.appendingPathComponent("账单.txt"))
    let board = NSPasteboard.withUniqueName()
    defer { board.releaseGlobally() }
    let mailbox = FinderMailbox(root: root.appendingPathComponent("group", isDirectory: true))
    let settings = FinderController(mailbox: mailbox, board: board, executable: nil)
    precondition(FinderRegistration.embedded(in: .main) == nil)
    precondition(mailbox.formats == FinderFormats.defaults)
    try settings.save(["txt", "d.ts", "md", "中文"])
    precondition(mailbox.formats == settings.formats)
    precondition(FinderFormats.clean(" .txt ") == "txt")
    for item in [".", "../log", "a/b", "a:b", "txt\0", "a..b", "txt ", "-o", ""] {
      precondition(!FinderFormats.valid([item]))
    }
    precondition(!FinderFormats.valid(["md", "MD"]) && !FinderFormats.valid([]))
    precondition(!FinderFormats.valid((1...13).map(String.init)))

    func menu(_ kind: FIMenuKind, _ urls: [URL], _ folder: URL?) -> NSMenu {
      FinderMenu.make(kind: kind, selected: urls, target: folder, formats: mailbox.formats,
        owner: NSApp!, action: #selector(NSApplication.hide(_:)))!
    }
    let plain = menu(.contextualMenuForItems, [source], desktop)
    precondition(plain.items.map(\.title) == ["压缩为干净 ZIP", "剪切"])
    let images = [desktop.appendingPathComponent("屏幕截图.PNG"), desktop.appendingPathComponent("相片.jpeg")]
    let imageMenu = menu(.contextualMenuForItems, images, desktop)
    precondition(imageMenu.items.first?.title == "压缩图片")
    precondition(FinderMenu.request(imageMenu.items[0], selected: images, target: desktop)?.action == .image)
    precondition(FinderMenu.request(imageMenu.items[0], selected: images + [source], target: desktop) == nil)
    let selected = menu(.contextualMenuForItems, [archive], desktop)
    precondition(selected.items.first?.title == "解压到同名文件夹")
    let extract = FinderMenu.request(selected.items[0], selected: [archive], target: desktop)!
    precondition(extract.action == .extract && extract.paths == [archive.path])
    precondition(FinderMenu.request(selected.items[0], selected: [source], target: desktop) == nil)
    let many = menu(.contextualMenuForItems, [source, archive], desktop)
    let compress = FinderMenu.request(many.items[0], selected: [source, archive], target: desktop)!
    precondition(compress.action == .archive && compress.paths == [source.path, archive.path])
    let folder = menu(.contextualMenuForItems, [destination], desktop)
    let noSlash = URL(fileURLWithPath: destination.path, isDirectory: false)
    precondition(menu(.contextualMenuForItems, [noSlash], desktop).item(withTitle: "新建文件") != nil)
    let submenu = folder.item(withTitle: "新建文件")!.submenu!
    let create = FinderMenu.request(submenu.items[1], selected: [destination], target: desktop)!
    precondition(create.action == .create && create.suffix == "d.ts" && create.paths == [destination.path])
    let blank = menu(.contextualMenuForContainer, [source], desktop)
    let paste = FinderMenu.request(blank.items.last!, selected: [source], target: desktop)!
    precondition(paste.action == .paste && paste.paths == [desktop.path])
    precondition(FinderMenu.request(blank.items.last!, selected: [source], target: nil) == nil)
    let side = menu(.contextualMenuForSidebar, [], destination)
    precondition(side.items.map(\.title) == blank.items.map(\.title))
    precondition(menu(.toolbarItemMenu, [], nil).items.first?.title.contains("设置") == true)

    try mailbox.send(compress)
    try mailbox.send(create)
    let messages = mailbox.take()
    precondition(messages.count == 2 && messages[0].paths == compress.paths && messages[1].suffix == "d.ts")
    precondition(mailbox.take().isEmpty)
    try mailbox.send(paste)
    precondition(mailbox.take(now: Date().addingTimeInterval(100)).isEmpty && mailbox.take().isEmpty)
    precondition(!FinderRequest(.extract, [source]).valid() && !FinderRequest(.create, [desktop], suffix: "../bad").valid())
    precondition(!FinderRequest(.cut, [URL(string: "https://example.com")!]).valid())
    precondition(!FinderRequest(.settings, [desktop]).valid())
    precondition(!FinderRequest(.archive, [source, source]).valid())
    try mailbox.send(.init(.settings))
    var opened = 0
    settings.openSettings = { opened += 1 }
    settings.start()
    precondition(opened == 1)
    try mailbox.send(.init(.settings))
    DistributedNotificationCenter.default().postNotificationName(mailbox.notification, object: nil,
      userInfo: nil, deliverImmediately: true)
    try await until("A warm extension request was not received") { opened == 2 }
    precondition(mailbox.take().isEmpty)

    let first = try FinderFiles.create(in: destination, suffix: "txt")
    let second = try FinderFiles.create(in: destination, suffix: "txt")
    let third = try FinderFiles.create(in: destination, suffix: "d.ts", name: "中文")
    precondition(first.lastPathComponent == "未命名.txt" && second.lastPathComponent == "未命名 2.txt")
    precondition(third.lastPathComponent == "中文.d.ts")
    precondition((try? FinderFiles.create(in: destination, suffix: "../x")) == nil)
    precondition((try? FinderFiles.create(in: destination, suffix: "txt", name: "../escaped")) == nil)

    let clipboard = FinderClipboard(board: board)
    try clipboard.cut([source])
    clipboard.reset()
    precondition(board.string(forType: .fileURL) == nil)
    try clipboard.cut([source])
    board.clearContents()
    board.setString("new contents", forType: .string)
    clipboard.reset()
    precondition(board.string(forType: .string) == "new contents")
    try clipboard.cut([desktop, source])
    let overlapping = try clipboard.current()
    precondition((try? overlapping.perform(to: destination)) == nil && FileManager.default.fileExists(atPath: source.path))
    try clipboard.cut([source])
    let moving = try clipboard.current()
    precondition(moving.move && FileManager.default.fileExists(atPath: source.path))
    precondition((try? moving.perform(to: desktop)) == nil)
    let files = try moving.perform(to: destination)
    clipboard.finish(moving)
    precondition(files.count == 1 && files[0].lastPathComponent == "账单 2.txt")
    precondition(!FileManager.default.fileExists(atPath: source.path))
    precondition((try? String(contentsOf: files[0], encoding: .utf8)) == "payload")
    precondition((try? String(contentsOf: destination.appendingPathComponent("账单.txt"), encoding: .utf8)) == "keep")
    precondition((try? clipboard.current()) == nil)
    try clipboard.cut([third])
    board.clearContents()
    precondition(board.writeObjects([files[0] as NSURL]))
    let copy = try clipboard.current()
    precondition(!copy.move)
    let copied = try copy.perform(to: desktop)
    precondition(copied.count == 1 && FileManager.default.fileExists(atPath: files[0].path))
    precondition(FileManager.default.fileExists(atPath: third.path))
    try clipboard.cut([third])
    try FileManager.default.removeItem(at: third)
    try write("replacement", third)
    let changed = try clipboard.current()
    precondition((try? changed.perform(to: desktop)) == nil)
    clipboard.reset()
    precondition((try? clipboard.current()) == nil)
    let nested = destination.appendingPathComponent("child", isDirectory: true)
    try FileManager.default.createDirectory(at: nested, withIntermediateDirectories: false)
    try clipboard.cut([destination])
    let recursive = try clipboard.current()
    precondition((try? recursive.perform(to: nested)) == nil && (try? recursive.perform(to: destination)) == nil)
    let link = root.appendingPathComponent("link")
    try FileManager.default.createSymbolicLink(at: link, withDestinationURL: desktop)
    precondition((try? FinderFiles.Source(link)) == nil)
    precondition((try? FinderFiles.create(in: link, suffix: "txt")) == nil)
    try clipboard.cut([first, second])
    let multi = try clipboard.current()
    let moved = try multi.perform(to: desktop)
    precondition(moved.count == 2 && moved.allSatisfy { FileManager.default.fileExists(atPath: $0.path) })
    clipboard.finish(multi)
    if getuid() != 0 {
      let blocked = desktop.appendingPathComponent("受限.txt")
      try write("keep", blocked)
      precondition(chmod(blocked.path, 0) == 0)
      defer { chmod(blocked.path, 0o600) }
      let inputs = try [moved[0], blocked].map(FinderFiles.Source.init)
      let partial = FinderFiles.Transfer(sources: inputs, move: false, boardChange: 0)
      do {
        _ = try partial.perform(to: destination)
        preconditionFailure("A denied item was copied")
      } catch let error as FinderFiles.Partial {
        precondition(error.denied && error.completed.count == 1 && error.total == 2)
        precondition(FileManager.default.fileExists(atPath: error.completed[0].path))
        precondition(inputs.allSatisfy { FileManager.default.fileExists(atPath: $0.url.path) })
        let names = try FileManager.default.contentsOfDirectory(atPath: destination.path)
        precondition(!names.contains("受限.txt") && !names.contains { $0.hasPrefix(".ark-copy-") })
      }
    }
    if let volume = ProcessInfo.processInfo.environment["ARK_FINDER_TEST_VOLUME"] {
      let target = URL(fileURLWithPath: volume, isDirectory: true).appendingPathComponent(UUID().uuidString, isDirectory: true)
      try FileManager.default.createDirectory(at: target, withIntermediateDirectories: false)
      defer { try? FileManager.default.removeItem(at: target) }
      try write("跨卷保留原件", moved[0])
      try clipboard.cut(moved)
      let crossVolume = try clipboard.current()
      do {
        _ = try crossVolume.perform(to: target)
        preconditionFailure("Cross-volume move must not delete source files")
      } catch is FinderFiles.CrossVolume {}
      precondition((try? FileManager.default.contentsOfDirectory(atPath: target.path)) == [])
      let saved = try crossVolume.perform(to: target, copyOnly: true)
      clipboard.finish(crossVolume)
      precondition(saved.count == moved.count && (try? clipboard.current()) == nil)
      for (original, copy) in zip(moved, saved) {
        let before = try Data(contentsOf: original), after = try Data(contentsOf: copy)
        precondition(before == after && MacFileMark.read(original)?.identity.device != MacFileMark.read(copy)?.identity.device)
      }
      print("Finder · cross-volume move blocked, explicit copy retained every original")
    }
    settings.reset()
    print("Finder · selection, folders, blank area, ZIP detection, settings, one-shot mailbox, cut/copy, duplicate names, source replacement and self-moves passed")
    if let path = ProcessInfo.processInfo.environment["ARK_FINDER_WORKER"] {
      try await finderWorker(URL(fileURLWithPath: path), root: root)
    }
  }

  @MainActor private static func finderWorker(_ executable: URL, root: URL) async throws {
    let app = executable.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    if app.pathExtension == "app", let bundle = Bundle(url: app),
       FileManager.default.fileExists(atPath: app.appendingPathComponent("Contents/PlugIns/ArkFinder.appex").path) {
      precondition(FinderRegistration.embedded(in: bundle)?.lastPathComponent == "ArkFinder.appex")
    }
    let worker = FinderWorker(executable: executable)
    let src = root.appendingPathComponent("账单资料", isDirectory: true)
    try write("test", src.appendingPathComponent("内容.txt"))
    try write("ignore", src.appendingPathComponent(".DS_Store"))
    func invoke(_ request: FinderRequest) async throws -> FinderWorker.Output {
      try await withCheckedThrowingContinuation { continuation in
        worker.run(request, progress: { _, _ in }, completion: { continuation.resume(with: $0) })
      }
    }
    let zip = try await invoke(.init(.archive, [src])).urls[0]
    let folder = try await invoke(.init(.extract, [zip])).urls[0]
    precondition(folder.lastPathComponent == "账单资料 2")
    precondition((try? String(contentsOf: folder.appendingPathComponent("内容.txt"), encoding: .utf8)) == "test")
    precondition(!FileManager.default.fileExists(atPath: folder.appendingPathComponent(".DS_Store").path))
    let photo = root.appendingPathComponent("图片.PNG")
    let tiny = root.appendingPathComponent("像素.png")
    let invalid = root.appendingPathComponent("损坏.jpg")
    try picture(photo, side: 512, red: 0.9, blue: 0.3)
    try write("no image", invalid)
    try Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC")!.write(to: tiny)
    let before = try Data(contentsOf: photo)
    let batch = try await invoke(.init(.image, [photo, invalid, tiny]))
    precondition(batch.skipped == 1 && batch.unchanged == 1 && batch.saved > 0 && !batch.cancelled)
    precondition(batch.urls.map(\.lastPathComponent) == ["图片-压缩.PNG"])
    let optimized = try Data(contentsOf: batch.urls[0])
    precondition(optimized.count + Int(batch.saved) == before.count && (try? Data(contentsOf: photo)) == before)
    precondition(NSBitmapImageRep(data: optimized)?.pixelsWide == 512)
    let noChange = try await invoke(.init(.image, [tiny]))
    precondition(noChange.unchanged == 1 && noChange.paths.isEmpty && noChange.saved == 0)
    do {
      _ = try await invoke(.init(.image, [invalid]))
      preconditionFailure("Corrupt image unexpectedly processed")
    } catch let error as FinderIssue { precondition(error.message.contains("解码")) }
    if getuid() != 0 {
      precondition(chmod(photo.path, 0) == 0)
      defer { chmod(photo.path, 0o600) }
      for action in [FinderRequest.Action.archive, .image] {
        do {
          _ = try await invoke(.init(action, [photo]))
          preconditionFailure("Inaccessible input was read")
        } catch let error as FinderIssue { precondition(error.denied) }
      }
      let mixed = try await invoke(.init(.image, [tiny, photo]))
      precondition(mixed.skipped == 1 && mixed.accessDenied == 1 && mixed.unchanged == 1)
      for files in [[photo, invalid], [invalid, photo]] {
        let skipped = try await invoke(.init(.image, files))
        precondition(skipped.paths.isEmpty && skipped.skipped == 2 && skipped.accessDenied == 1)
      }
    }
    let large = root.appendingPathComponent("取消.bin")
    try Data().write(to: large)
    let handle = try FileHandle(forWritingTo: large)
    try handle.truncate(atOffset: 512 * 1024 * 1024)
    try handle.close()
    var progressed = false
    let outcome: Result<FinderWorker.Output, Error> = await withCheckedContinuation { continuation in
      worker.run(.init(.archive, [large]), progress: { done, total in
        if done > 0 && total >= done && !progressed { progressed = true; worker.cancel() }
      }, completion: { continuation.resume(returning: $0) })
    }
    guard case .failure(is CancellationError) = outcome, progressed else { preconditionFailure("Worker did not cancel cleanly") }
    let contents = try FileManager.default.contentsOfDirectory(atPath: root.path)
    precondition(!contents.contains("取消.bin.zip") && !contents.contains(where: { $0.hasPrefix(".ark-") }))
    print("Finder · native ZIP round trip, image selection, bad inputs, unchanged originals, progress, cancellation and staging cleanup passed")
  }
}
