import AppKit

struct MacProcessInfo: Identifiable, Equatable {
  var id: pid_t { pid }
  let pid: pid_t
  let parent: pid_t
  let start: UInt64
  let name: String
  let bytes: Int64

  static func bsd(_ pid: pid_t) -> proc_bsdinfo? {
    var entry = proc_bsdinfo()
    let size = Int32(MemoryLayout.size(ofValue: entry))
    guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &entry, size) == size, entry.pbi_uid == getuid() else { return nil }
    return entry
  }

  static func footprint(_ pid: pid_t) -> Int64? {
    var usage = rusage_info_v2()
    let result = withUnsafeMutablePointer(to: &usage) { raw in
      raw.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(pid, RUSAGE_INFO_V2, $0) }
    }
    guard result == 0, usage.ri_phys_footprint > 0 else { return nil }
    return Int64(clamping: usage.ri_phys_footprint)
  }

  static func sample() -> [Self] {
    let count = Int(proc_listpids(UInt32(PROC_UID_ONLY), getuid(), nil, 0))
    guard count > 0 else { return [] }
    var ids = [pid_t](repeating: 0, count: min(65536, count / 4 + 256))
    let actual = ids.withUnsafeMutableBytes { proc_listpids(UInt32(PROC_UID_ONLY), getuid(), $0.baseAddress, Int32($0.count)) }
    var buffer = [CChar](repeating: 0, count: 512)
    return ids.prefix(max(0, Int(actual) / 4)).compactMap { pid in
      guard pid > 1, let entry = bsd(pid) else { return nil }
      guard let bytes = footprint(pid), proc_name(pid, &buffer, 512) > 0 else { return nil }
      return Self(pid: pid, parent: pid_t(entry.pbi_ppid), start: entry.pbi_start_tvsec,
                  name: String(cString: buffer), bytes: bytes)
    }
  }
}

struct MacAppUsage: Identifiable {
  struct App {
    let name: String
    let bundle: String
    let path: URL?
    let canQuit: Bool
  }
  let process: MacProcessInfo
  let app: App?
  let children: [MacProcessInfo]
  let bytes: Int64
  var id: pid_t { process.pid }
  var name: String { app?.name ?? process.name }

  @MainActor static func applications() -> [pid_t: App] {
    var values = [pid_t: App]()
    for app in NSWorkspace.shared.runningApplications where !app.isTerminated && app.processIdentifier > 1 {
      guard app.activationPolicy == .regular || app.processIdentifier == getpid(), let name = app.localizedName else { continue }
      let bundle = app.bundleIdentifier ?? ""
      let canQuit = app.processIdentifier != getpid() && !bundle.isEmpty && bundle != Bundle.main.bundleIdentifier &&
        !["com.apple.finder","com.apple.dock","com.apple.loginwindow","com.apple.systemuiserver"].contains(bundle)
      values[app.processIdentifier] = App(name: name, bundle: bundle, path: app.bundleURL, canQuit: canQuit)
    }
    return values
  }

  static func group(_ processes: [MacProcessInfo], apps: [pid_t: App]) -> [Self] {
    let lookup = Dictionary(processes.map { ($0.pid, $0) }, uniquingKeysWith: { a, _ in a })
    var children = [pid_t: [MacProcessInfo]]()
    for item in lookup.values {
      var root = item
      var seen = Set<pid_t>()
      while apps[root.pid] == nil, let parent = lookup[root.parent], seen.insert(root.pid).inserted,
        parent.start <= root.start, seen.count < 32 {
        root = parent
      }
      let key = apps[root.pid] != nil ? root.pid : item.pid
      children[key, default: []].append(item)
    }
    return children.compactMap { pid, group -> Self? in
      guard let process = lookup[pid] else { return nil }
      return Self(process: process, app: apps[pid],
        children: group.filter { $0.pid != pid }.sorted { $0.bytes > $1.bytes }, bytes: group.reduce(0) { $0 + $1.bytes })
    }.sorted { $0.bytes == $1.bytes ? $0.id < $1.id : $0.bytes > $1.bytes }
  }

  @MainActor func requestQuit() -> Bool {
    guard let app, app.canQuit, id > 1, id != getpid(), let current = NSRunningApplication(processIdentifier: id),
      current.activationPolicy == .regular, !current.isTerminated, app.bundle == current.bundleIdentifier,
      current.bundleURL == app.path, MacProcessInfo.bsd(id)?.pbi_start_tvsec == process.start else { return false }
    return current.terminate()
  }
}

