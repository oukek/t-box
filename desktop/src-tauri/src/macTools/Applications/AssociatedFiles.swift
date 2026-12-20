import AppKit

/// A restored or reinstalled copy makes "leftover files" active data again.
/// Recheck the bundle at commit time, including duplicates outside /Applications
/// that Launch Services knows about.
struct MacAppAssociation {
  let app: MacInstalledApp
  let residual: Bool

  func validate(removed: Set<String>) throws {
    let original = MacFileMark.read(app.url)
    if residual || original != nil || !removed.contains(app.id) {
      guard original == app.mark, MacInstalledApp.read(app.url)?.bundle == app.bundle else { throw MacReviewError.changed }
    }
    let urls: [URL]
    if #available(macOS 12, *) {
      urls = NSWorkspace.shared.urlsForApplications(withBundleIdentifier: app.bundle)
    } else {
      urls = [NSWorkspace.shared.urlForApplication(withBundleIdentifier: app.bundle)].compactMap { $0 }
    }
    for url in urls where url.path != app.url.path && !url.pathComponents.contains(".Trash") &&
      !url.pathComponents.contains(".Trashes") {
      if MacInstalledApp.read(url)?.bundle == app.bundle { throw MacReviewError.installed }
    }
  }
}

/// System extensions, drivers and machine-wide services require their own
/// removal flow. Show exact matches as references, never as deletable rows.
struct MacManagedComponent: Identifiable {
  let url: URL
  let title: String
  var id: String { url.path }

  static func references(for app: MacInstalledApp, shared: URL = URL(fileURLWithPath: "/Library")) -> [Self] {
    var found = [Self]()
    for folder in ["LaunchAgents", "LaunchDaemons"] {
      let url = shared.appendingPathComponent(folder + "/" + app.bundle + ".plist")
      if MacStartupItem.plist(url)?["Label"] as? String == app.bundle {
        found.append(.init(url: url, title: "共享启动项"))
      }
    }
    let helper = shared.appendingPathComponent("PrivilegedHelperTools/" + app.bundle)
    if MacFileMark.read(helper)?.isFile == true && MacFileSafety.canonical(helper) {
      found.append(.init(url: helper, title: "系统辅助程序"))
    }
    let extensions = app.url.appendingPathComponent("Contents/Library/SystemExtensions")
    if MacFileMark.read(extensions)?.directory == true, MacFileSafety.canonical(extensions),
       let urls = try? FileManager.default.contentsOfDirectory(at: extensions, includingPropertiesForKeys: []) {
      for url in urls where ["systemextension", "dext", "kext"].contains(url.pathExtension.lowercased()) && MacFileSafety.canonical(url) {
        found.append(.init(url: url, title: "随应用提供的系统扩展"))
      }
    }
    let kernels = shared.appendingPathComponent("Extensions")
    if let list = try? FileManager.default.contentsOfDirectory(at: kernels, includingPropertiesForKeys: []) {
      for url in list where url.pathExtension == "kext" {
        guard MacFileSafety.canonical(url), let info = MacStartupItem.plist(url.appendingPathComponent("Contents/Info.plist")),
              info["CFBundleIdentifier"] as? String == app.bundle else { continue }
        found.append(.init(url: url, title: "内核扩展"))
      }
    }
    if let url = app.uninstaller { found.append(.init(url: url, title: "随应用提供的卸载器")) }
    return found
  }
}

