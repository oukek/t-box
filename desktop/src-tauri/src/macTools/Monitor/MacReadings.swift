import Foundation

enum MacUnits {
  static func size(_ value: Int64, binary: Bool = false, compact: Bool = false) -> String {
    let base = binary ? 1024.0 : 1000.0
    let units = compact ? ["B", "K", "M", "G", "T", "P"] : ["B", "KB", "MB", "GB", "TB", "PB"]
    var amount = Double(max(0, value))
    var i = 0
    while amount >= base && i < units.count - 1 { amount /= base; i += 1 }
    let decimals = i == 0 || amount >= 100 || (compact && amount >= 10) ? 0 : 1
    return String(format: "%.*f", decimals, amount) + (compact ? "" : " ") + units[i]
  }

  static func percent(_ number: Double?) -> String {
    guard let number, number.isFinite else { return "—" }
    return "\(Int(min(100, max(0, number)).rounded()))%"
  }

  // Rounding a large disk to whole GB conceals hundreds of MB of change.
  // Use a stable unit across ticks, including when a volume crosses 1 TB.
  static func diskSize(_ bytes: Int64, compact: Bool = false) -> String {
    guard bytes >= 1_000_000_000 else { return size(bytes, compact: compact) }
    return String(format: compact ? "%.1fG" : "%.2f GB", Double(bytes) / 1_000_000_000)
  }

  static func diskPercent(_ value: Double?) -> String {
    guard let value, value.isFinite else { return "—" }
    return String(format: "%.1f%%", min(100, max(0, value)))
  }
}

struct MacCapacity: Equatable {
  let total: Int64
  let free: Int64
  var used: Int64 { max(0, total - free) }
  var percent: Double? { total > 0 ? Double(used) / Double(total) * 100 : nil }
  var freeLabel: String { MacUnits.diskSize(free) }
  var availability: String {
    "当前可用 \(free) 字节。移进废纸篓的文件仍占用磁盘，空间以系统实际释放为准。"
  }
  static func disk(at url: URL = FileManager.default.homeDirectoryForCurrentUser) -> Self? {
    var fs = statfs()
    guard statfs(url.path, &fs) == 0, fs.f_blocks > 0 else { return nil }
    let block = Int64(fs.f_bsize)
    return .init(total: Int64(fs.f_blocks) * block, free: Int64(fs.f_bavail) * block)
  }
}

struct MacMemory {
  let ram: MacCapacity
  let wired: Int64
  let compressed: Int64
  let cached: Int64
  let swap: Int64?
  let pressure: Int?
  let freePages: Int64
  let inactive: Int64
  let purgeable: Int64
  let swapOuts: UInt64

  var state: String {
    switch pressure {
    case 1: return "正常"
    case 2: return "偏高"
    case 4: return "高"
    default: return "未提供"
    }
  }

  static func read() -> Self? {
    var info = vm_statistics64()
    var length = mach_msg_type_number_t(MemoryLayout.size(ofValue: info) / MemoryLayout<integer_t>.size)
    let count = Int(length)
    let host = mach_host_self()
    defer { mach_port_deallocate(mach_task_self_, host) }
    let result = withUnsafeMutablePointer(to: &info) {
      $0.withMemoryRebound(to: integer_t.self, capacity: count) {
        host_statistics64(host, HOST_VM_INFO64, $0, &length)
      }
    }
    guard result == KERN_SUCCESS else { return nil }
    let page = Int64(vm_kernel_page_size)
    let total = Int64(ProcessInfo.processInfo.physicalMemory)
    let wired = Int64(info.wire_count) * page
    let compressed = Int64(info.compressor_page_count) * page
    let cached = (Int64(info.external_page_count) + Int64(info.purgeable_count)) * page
    // Same definition before and after reclaim, in the menu and in the window.
    // This includes active file-backed pages and can differ from Activity Monitor.
    let used = wired + compressed + Int64(info.active_count) * page
    var swap = xsw_usage()
    var size = MemoryLayout.size(ofValue: swap)
    let haveSwap = sysctlbyname("vm.swapusage", &swap, &size, nil, 0) == 0
    var level = Int32(0)
    size = MemoryLayout.size(ofValue: level)
    let havePressure = sysctlbyname("kern.memorystatus_vm_pressure_level", &level, &size, nil, 0) == 0
    return .init(ram: .init(total: total, free: max(0, total - used)), wired: wired, compressed: compressed,
      cached: cached, swap: haveSwap ? Int64(swap.xsu_used) : nil, pressure: havePressure ? Int(level) : nil,
      freePages: Int64(info.free_count) * page, inactive: Int64(info.inactive_count) * page,
      purgeable: Int64(info.purgeable_count) * page, swapOuts: info.swapouts)
  }
}

struct MacCPUTicks {
  let user: UInt32
  let system: UInt32
  let idle: UInt32
  let nice: UInt32

  static func read() -> Self? {
    var load = host_cpu_load_info()
    var length = mach_msg_type_number_t(MemoryLayout.size(ofValue: load) / MemoryLayout<integer_t>.size)
    let count = Int(length)
    let host = mach_host_self()
    defer { mach_port_deallocate(mach_task_self_, host) }
    let result = withUnsafeMutablePointer(to: &load) {
      $0.withMemoryRebound(to: integer_t.self, capacity: count) { host_statistics(host, HOST_CPU_LOAD_INFO, $0, &length) }
    }
    guard result == KERN_SUCCESS else { return nil }
    let t = load.cpu_ticks
    return Self(user: t.0, system: t.1, idle: t.2, nice: t.3)
  }

  func usage(since old: Self) -> Double? {
    let busy = Double(user &- old.user) + Double(system &- old.system) + Double(nice &- old.nice)
    let total = busy + Double(idle &- old.idle)
    return total > 0 ? 100 * busy / total : nil
  }
}

struct MacTraffic: Equatable {
  let incoming: Int64
  let outgoing: Int64
  func rate(_ down: Bool, compact: Bool = false) -> String {
    MacUnits.size(down ? incoming : outgoing, compact: compact) + (compact ? "" : "/s")
  }
}

struct MacNetworkCounters {
  let time: TimeInterval
  let interfaces: [UInt16: (rx: UInt64, tx: UInt64)]

  func rate(since old: Self) -> MacTraffic? {
    let dt = time - old.time
    guard dt >= 0.1, dt < 10 else { return nil }
    var rx = 0.0, tx = 0.0
    for (id, current) in interfaces {
      guard let start = old.interfaces[id], current.rx >= start.rx, current.tx >= start.tx else { continue }
      rx += Double(current.rx - start.rx)
      tx += Double(current.tx - start.tx)
    }
    guard rx / dt < Double(Int64.max), tx / dt < Double(Int64.max) else { return nil }
    return MacTraffic(incoming: Int64(rx / dt), outgoing: Int64(tx / dt))
  }

  static func read() -> Self? {
    var mib: [Int32] = [CTL_NET, PF_ROUTE, 0, 0, NET_RT_IFLIST2, 0]
    var size = 0
    guard sysctl(&mib, 6, nil, &size, nil, 0) == 0, size > 0, size < 16_777_216 else { return nil }
    let buffer = UnsafeMutableRawPointer.allocate(byteCount: size, alignment: 8)
    defer { buffer.deallocate() }
    guard sysctl(&mib, 6, buffer, &size, nil, 0) == 0 else { return nil }
    var values: [UInt16: (UInt64, UInt64)] = [:]
    var offset = 0
    while offset + 4 <= size {
      let current = buffer.advanced(by: offset)
      let length = Int(current.loadUnaligned(as: UInt16.self))
      guard length >= 4, offset + length <= size else { break }
      defer { offset += length }
      guard length >= MemoryLayout<if_msghdr2>.size, current.load(fromByteOffset: 3, as: UInt8.self) == RTM_IFINFO2 else { continue }
      let message = current.loadUnaligned(as: if_msghdr2.self)
      guard message.ifm_flags & IFF_UP != 0, message.ifm_flags & IFF_LOOPBACK == 0 else { continue }
      var name = [CChar](repeating: 0, count: Int(IF_NAMESIZE))
      guard if_indextoname(UInt32(message.ifm_index), &name) != nil else { continue }
      let interface = String(cString: name)
      // Count traffic on the physical interface once, not again on utun,
      // bridges, virtual machines, peer-to-peer Wi-Fi or loopback.
      guard ["en", "pdp_ip", "wwan"].contains(where: { interface.hasPrefix($0) }) else { continue }
      values[message.ifm_index] = (message.ifm_data.ifi_ibytes, message.ifm_data.ifi_obytes)
    }
    return .init(time: ProcessInfo.processInfo.systemUptime, interfaces: values)
  }
}

