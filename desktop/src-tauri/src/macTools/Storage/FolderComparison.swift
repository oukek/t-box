import CryptoKit
import Foundation

/// Comparing whole folders is an explicit mode. Selected roots never overlap,
/// and they are never mixed with the ordinary file-level recommendations.
enum MacFolderComparison {
  static func scan(_ input: [URL], job: MacScanJob) throws -> MacScanReport {
    let roots = MacStorageScan.normalized(input)
    guard roots.count > 1, roots.count == input.count else { throw MacReviewError.folderSelection }
    var matches = [SHA256.Digest: [MacItem]]()
    job.progress.stage = "比对目录结构和文件内容"
    job.progress.total = roots.count
    for root in roots {
      defer { job.progress.completed += 1 }
      try job.tick()
      guard let mark = job.metadata(root, missing: "所选目录已不存在") else { continue }
      guard mark.directory, MacFileSafety.mayTrash(root, mark: mark),
            MacStorageScan.allowed(root), !root.lastPathComponent.hasPrefix(".") else {
        job.progress.skip("跳过受保护目录")
        continue
      }
      do {
        var signature = SHA256()
        let tree = try MacFileSafety.measure(root, root: mark, job: job) { child, info in
          guard MacStorageScan.allowed(child), !info.link, !info.isFile || info.links == 1,
            !child.lastPathComponent.hasPrefix(".") || child.lastPathComponent == ".DS_Store" else {
            throw MacReviewError.protected
          }
          // NUL cannot occur in a POSIX file name. Explicit type and length
          // boundaries keep empty directories distinct from empty files.
          let relative = child.path.dropFirst(root.path.count + 1)
          signature.update(data: Data([info.directory ? 1 : 0]))
          signature.update(data: Data(relative.utf8))
          signature.update(data: Data([0]))
          if info.isFile {
            let file = MacItem(url: child, mark: info, group: "")
            signature.update(data: Data(try MacStorageScan.digest(file, job: job)))
          }
        }
        guard tree.bytes > 0 else { continue }
        let entry = MacItem(url: root, mark: mark, group: "", detail: "所选目录下的相对路径和文件内容一致",
          cautious: true, footprint: tree)
        matches[signature.finalize(), default: []].append(entry)
      } catch is CancellationError { throw CancellationError() }
      catch { job.progress.skip(error, at: root, otherwise: "跳过包含隐藏项目、链接、受保护资料或内容变化的目录") }
    }
    var result = MacScanReport(progress: job.progress, protectLast: true)
    let groups = matches.values.filter { $0.count > 1 }.sorted { $0[0].id < $1[0].id }
    for (index, group) in groups.enumerated() {
      for var item in group {
        item.group = "重复目录 \(index + 1)"
        result.items.append(item)
      }
    }
    return result
  }
}

