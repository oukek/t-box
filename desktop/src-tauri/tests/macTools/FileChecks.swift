import CryptoKit
import Foundation
import AppKit
import ImageIO
import UniformTypeIdentifiers

enum MacToolChecks {
  static func fixture() throws -> URL {
    // Make exactly one temporary workspace under the caller-supplied test
    // directory. Never use a real browser profile, application or Trash.
    let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath, isDirectory: true)
      .appendingPathComponent("output/mac-tools/tests-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    return root.resolvingSymlinksInPath()
  }

  static func write(_ value: String, _ url: URL) throws {
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data(value.utf8).write(to: url)
  }

  static func picture(_ url: URL, side: Int, red: CGFloat, blue: CGFloat) throws {
    let ctx = CGContext(data: nil, width: side, height: side, bitsPerComponent: 8, bytesPerRow: 0,
      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    ctx.setFillColor(red: red, green: 0.1, blue: blue, alpha: 1)
    ctx.fill(CGRect(x: 0, y: 0, width: side, height: side))
    ctx.setFillColor(gray: 1, alpha: 1)
    ctx.fillEllipse(in: CGRect(x: side / 4, y: side / 4, width: side / 2, height: side / 2))
    let destination = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil)!
    CGImageDestinationAddImage(destination, ctx.makeImage()!, nil)
    precondition(CGImageDestinationFinalize(destination))
  }

  static func files() throws {
    let root = try fixture()
    let fm = FileManager.default
    defer { try? fm.removeItem(at: root) }
    let target = root.appendingPathComponent("selected")
    let nested = target.appendingPathComponent("sub")
    let outside = root.appendingPathComponent("extra")
    let a = target.appendingPathComponent("source.txt")
    let b = nested.appendingPathComponent("copy.txt")
    let c = nested.appendingPathComponent("different.txt")
    let linked = target.appendingPathComponent("hardlink.txt")
    try write("abcdef", a)
    try write("abcdef", b)
    try write("abcdeg", c)
    try write("abcdef", outside)
    try fm.linkItem(at: outside, to: linked)
    let symlink = nested.appendingPathComponent("link.txt")
    try fm.createSymbolicLink(at: symlink, withDestinationURL: outside)
    try write("abcdef", nested.appendingPathComponent("Hidden.app/Contents/test.txt"))
    let package = nested.appendingPathComponent("Hidden.app")
    let roots = [nested, target, nested]
    precondition(MacStorageScan.normalized(roots).map(\.path) == [target.path])
    let alias = root.appendingPathComponent("selected-link")
    try fm.createSymbolicLink(at: alias, withDestinationURL: target)
    precondition(MacStorageScan.normalized([alias, alias.appendingPathComponent("sub")]).isEmpty)
    let mixedRoots = try MacStorageScan.scan(.space, roots: [alias, nested], job: MacScanJob())
    precondition(mixedRoots.progress.issues.contains("跳过指向其他位置的目录链接"))
    do {
      _ = try MacFolderComparison.scan([alias, nested], job: MacScanJob())
      preconditionFailure("An explicitly selected symlink must not nominate its target for removal")
    } catch MacReviewError.folderSelection {}
    let scan = try MacStorageScan.scan(.duplicates, roots: roots, job: MacScanJob())
    precondition(scan.items.count == 2 && scan.items.filter(\.suggested).count == 1)
    precondition(Set(scan.items.map(\.url)) == [a,b])
    precondition(scan.validSelection([b.path]) && !scan.validSelection([a.path,b.path]))
    var moved: [URL] = []
    func attempt(_ report: MacScanReport, _ ids: Set<String>, running: Set<String> = []) -> MacTrash.Result {
      moved = []
      return MacTrash.commit(report, selected: ids, job: MacScanJob(), running: { running },
        move: { moved.append($0) })
    }
    precondition(attempt(scan, [a.path, b.path]).moved.isEmpty)
    precondition(attempt(scan, [b.path]).moved == [b.path] && moved == [b])
    precondition(attempt(scan, [outside.path]).moved.isEmpty && moved.isEmpty)
    try fm.removeItem(at: b)
    try fm.createSymbolicLink(at: b, withDestinationURL: outside)
    precondition(!attempt(scan, [b.path]).failures.isEmpty && moved.isEmpty)
    precondition(!attempt(scan, [a.path]).failures.isEmpty && moved.isEmpty)
    try fm.removeItem(at: b)
    try write("abcdef", b)
    let single = try MacFileSafety.candidate(package, group: "test", detail: "", job: MacScanJob(), blockedBy: ["test.app"])!
    var report = MacScanReport()
    report.items = [single]
    precondition(!attempt(report, [single.id], running: ["test.app"]).failures.isEmpty && moved.isEmpty)
    precondition(attempt(report, [single.id]).moved == [single.id])
    try write("modify", package.appendingPathComponent("Contents/test.txt"))
    precondition(!attempt(report, [single.id]).failures.isEmpty && moved.isEmpty)
    let placeholder = nested.appendingPathComponent("ghost.icloud")
    try write("abcdef", placeholder)
    let big = nested.appendingPathComponent("movie.mov")
    try write("", big)
    let file = try FileHandle(forWritingTo: big)
    try file.truncate(atOffset: 50_000_001)
    try file.close()
    let large = try MacStorageScan.scan(.large, roots: roots, job: MacScanJob())
    precondition(large.items.map(\.id) == [big.path] && large.items[0].group == "视频")
    let space = try MacStorageScan.scan(.space, roots: roots, job: MacScanJob())
    precondition(space.disk.contains { $0.url.path == nested.path && $0.folder && $0.bytes > 50_000_000 })
    try picture(target.appendingPathComponent("red.png"), side: 128, red: 1, blue: 0)
    try picture(target.appendingPathComponent("red-hi.png"), side: 256, red: 0.99, blue: 0)
    try picture(target.appendingPathComponent("blue.png"), side: 128, red: 0, blue: 1)
    let similar = try MacStorageScan.scan(.photos, roots: roots, job: MacScanJob())
    precondition(similar.items.count == 2 && similar.items[0].name == "red-hi.png" && !similar.items[0].suggested)
    precondition(!similar.validSelection(Set(similar.items.map(\.id))))
    let bounded = try MacStorageScan.scan(.duplicates, roots: roots, job: MacScanJob(), limit: 1)
    precondition(bounded.progress.limited && bounded.items.isEmpty)
    precondition(!MacFileSafety.canonical(symlink))
    let one = root.appendingPathComponent("First")
    let two = root.appendingPathComponent("Second")
    let third = root.appendingPathComponent("Third")
    for folder in [one, two, third] {
      try write("same", folder.appendingPathComponent("directory/data.txt"))
    }
    try fm.createDirectory(at: third.appendingPathComponent("empty"), withIntermediateDirectories: true)
    let folders = try MacFolderComparison.scan([one, two, third], job: MacScanJob())
    precondition(Set(folders.items.map(\.id)) == [one.path, two.path] && folders.items.allSatisfy(\.cautious))
    precondition(attempt(folders, [two.path]).moved == [two.path])
    try write("changed", one.appendingPathComponent("directory/data.txt"))
    precondition(attempt(folders, [two.path]).moved.isEmpty)
    try fm.createSymbolicLink(at: two.appendingPathComponent("link"), withDestinationURL: one)
    let protectedFolders = try MacFolderComparison.scan([one, two], job: MacScanJob())
    precondition(protectedFolders.items.isEmpty && protectedFolders.progress.skipped > 0)
    do {
      _ = try MacFolderComparison.scan([one, one.appendingPathComponent("directory")], job: MacScanJob())
      preconditionFailure("Parent and child cannot be compared as independent roots")
    } catch MacReviewError.folderSelection {}
    let hidden = target.appendingPathComponent("Private.photoslibrary/test")
    try write("one", hidden.appendingPathComponent("a"))
    try write("one", hidden.appendingPathComponent("b"))
    do {
      _ = try MacStorageScan.scan(.duplicates, roots: [hidden], job: MacScanJob())
      preconditionFailure("Photos packages require PhotoKit")
    } catch MacReviewError.noAccess {}
    print("Folder comparison · whole directories, nested changes, overlap, protected packages and links passed")
    print("Storage · nested scopes, exact duplicates, replaced files, retained copy, active apps, changed folders, similar photos and sparse files passed")
  }
}

