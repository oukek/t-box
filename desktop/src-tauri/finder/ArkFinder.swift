import AppKit
import FinderSync

/// The extension provides menus only. No badges, directory scans or file IO
/// against the selection take place inside Finder.
@objc(ArkFinder)
final class ArkFinder: FIFinderSync {
  private let mailbox = FinderMailbox.shared

  override init() {
    super.init()
    updateVolumes()
    let center = NSWorkspace.shared.notificationCenter
    for name in [NSWorkspace.didMountNotification, NSWorkspace.didUnmountNotification] {
      center.addObserver(self, selector: #selector(updateVolumes), name: name, object: nil)
    }
  }

  @objc private func updateVolumes() {
    let disks = FileManager.default.mountedVolumeURLs(includingResourceValuesForKeys: nil,
      options: [.skipHiddenVolumes]) ?? []
    FIFinderSyncController.default().directoryURLs = Set(disks + [URL(fileURLWithPath: "/", isDirectory: true)])
  }

  override func menu(for menuKind: FIMenuKind) -> NSMenu? {
    let finder = FIFinderSyncController.default()
    return FinderMenu.make(kind: menuKind, selected: finder.selectedItemURLs() ?? [], target: finder.targetedURL(),
      formats: mailbox?.formats ?? FinderFormats.defaults, owner: self, action: #selector(run(_:)))
  }

  @objc private func run(_ item: NSMenuItem) {
    let finder = FIFinderSyncController.default()
    guard let request = FinderMenu.request(item, selected: finder.selectedItemURLs() ?? [], target: finder.targetedURL()) else {
      NSSound.beep()
      return
    }
    do {
      guard let mailbox else { throw CocoaError(.fileWriteNoPermission) }
      try mailbox.send(request)
      DistributedNotificationCenter.default().postNotificationName(mailbox.notification, object: nil,
        userInfo: nil, deliverImmediately: true)
      let app = Bundle.main.bundleURL.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      guard app.pathExtension == "app", let identifier = Bundle.main.bundleIdentifier,
        NSRunningApplication.runningApplications(withBundleIdentifier: String(identifier.dropLast(".finder".count))).isEmpty else { return }
      let config = NSWorkspace.OpenConfiguration()
      config.activates = false
      config.addsToRecentItems = false
      NSWorkspace.shared.openApplication(at: app, configuration: config) { _, error in
        if error != nil { NSSound.beep() }
      }
    } catch { NSSound.beep() }
  }
}
