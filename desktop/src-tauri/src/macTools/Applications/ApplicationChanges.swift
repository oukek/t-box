import AppKit
import Combine
import CoreServices

/// Observe only the same application directories that the launcher enumerates.
/// FSEvents covers nested folders and volumes without a Spotlight index. Its
/// paths are hints only and are never passed to the application opener.
@MainActor
final class MacApplicationChanges {
  static let shared = MacApplicationChanges()
  private let metadata = NSMetadataQuery()
  private var stream: FSEventStreamRef?
  private let directories = PassthroughSubject<Void, Never>()
  private var identities: [MacFileMark.Identity?] = []

  lazy var changes: AnyPublisher<Void, Never> = {
    let spotlight = NotificationCenter.default.publisher(for: .NSMetadataQueryDidUpdate, object: metadata)
      .map { _ in () }
    let wake = NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.didWakeNotification).map { _ in () }
    // FSEvents cannot follow a user Applications folder that did not exist
    // at startup. Check only the known directory identities while a consumer
    // is on screen. Never subscribe to the parent (the user's whole home).
    let roots = Timer.publish(every: 1, tolerance: 0.1, on: .main, in: .common).autoconnect()
      .prepend(Date()).filter { [weak self] _ in self?.reconcile() == true }.map { _ in () }
    return directories.merge(with: spotlight, wake, roots)
      .throttle(for: .milliseconds(250), scheduler: DispatchQueue.main, latest: true)
      .share().eraseToAnyPublisher()
  }()

  private init() {
    metadata.predicate = NSPredicate(format: "%K == %@", NSMetadataItemContentTypeKey, "com.apple.application-bundle")
    metadata.searchScopes = LocalApplications.roots
    metadata.notificationBatchingInterval = 0.4
    metadata.start()
    _ = reconcile()
  }

  private func reconcile() -> Bool {
    let roots = LocalApplications.roots
    let next = roots.map { MacFileMark.read($0)?.identity }
    guard identities != next else { return false }
    identities = next
    if let stream {
      FSEventStreamStop(stream)
      FSEventStreamInvalidate(stream)
      FSEventStreamRelease(stream)
      self.stream = nil
    }
    let paths = roots.enumerated().compactMap { index, url in next[index] == nil ? nil : url.path }
    guard !paths.isEmpty else { return true }
    let flags = FSEventStreamCreateFlags(kFSEventStreamCreateFlagNoDefer)
    guard let feed = FSEventStreamCreate(nil, { _, _, _, _, _, _ in
      DispatchQueue.main.async { MacApplicationChanges.shared.directories.send(()) }
    }, nil, paths as CFArray, FSEventStreamEventId(kFSEventStreamEventIdSinceNow), 0.15, flags) else { return true }
    FSEventStreamSetDispatchQueue(feed, .main)
    guard FSEventStreamStart(feed) else {
      FSEventStreamInvalidate(feed)
      FSEventStreamRelease(feed)
      return true
    }
    stream = feed
    return true
  }

  deinit {
    metadata.stop()
    if let stream {
      FSEventStreamStop(stream)
      FSEventStreamInvalidate(stream)
      FSEventStreamRelease(stream)
    }
  }
}
