import Foundation

/// Manual operation only. Ask the VM to reclaim disposable pages by briefly
/// touching anonymous pages. The kernel alone chooses which pages to recycle.
enum MacReclaim {
  static let mib: Int64 = 1 << 20
  static let cooldown: TimeInterval = 10

  static func trimAllocator() {
    _ = malloc_zone_pressure_relief(nil, 0)
  }

  struct Operation: Sendable {
    var maximum: Int64 = .max
    var read: @Sendable () -> MacMemory? = { MacMemory.read() }
  }

  static func limit(_ sample: MacMemory) -> Int64 {
    guard sample.pressure == 1 else { return 0 }
    // Purgeable and inactive overlap. Preserve headroom even on small Macs.
    let reserve = max(768 * mib, sample.ram.total / 12)
    let available = sample.freePages + max(sample.inactive, sample.purgeable)
    return max(0, min(available - reserve, sample.ram.free - reserve,
      sample.ram.total / 12, 2048 * mib))
  }

  struct Result {
    let before: MacMemory
    let after: MacMemory
    let interrupted: Bool
    let requested: Int64

    var decrease: Int64 { max(0, before.ram.used - after.ram.used) }
    var label: String {
      let percent = 100 * Double(decrease) / Double(max(1, before.ram.total))
      let suffix = percent >= 0.1 ? String(format: "（约占总量 %.1f%%）", percent) : ""
      let change = decrease > 0 ? "整机内存占用下降 " + MacUnits.size(decrease, binary: true) + suffix : "整机内存占用未下降"
      if requested == 0 {
        let reason: String
        switch before.pressure {
        case 1: reason = interrupted ? "保护性停止" : "内存余量有限"
        case 2, 4: reason = "内存压力较高"
        default: reason = "无法判断内存压力"
        }
        return reason + "，仅回收方舟缓存。" + change
      }
      return (interrupted ? "已提前停止，" : "") + change
    }
  }

  /// Run outside the main actor. No elevated helper, unbounded allocations,
  /// killing apps, disk cache deletion or fallback to stressing the allocator.
  static func run(before: MacMemory, maximum: Int64 = .max, read: () -> MacMemory? = MacMemory.read,
                  cancelled: () -> Bool = { Task.isCancelled }) -> (touched: Int64, stopped: Bool) {
    let maxBytes = min(limit(before), maximum)
    var touched: Int64 = 0
    var held: [(UnsafeMutableRawPointer, Int)] = []
    defer {
      for (address, size) in held { munmap(address, size) }
      trimAllocator()
    }
    let page = Int(vm_kernel_page_size)
    let start = ProcessInfo.processInfo.systemUptime
    while touched < maxBytes {
      guard !cancelled(), ProcessInfo.processInfo.systemUptime - start < 2.5,
            let now = read(), now.pressure == 1, now.swapOuts == before.swapOuts,
            now.compressed <= before.compressed + 32 * mib,
            limit(now) > 0 else { return (touched, true) }
      let length = Int(min(maxBytes - touched, 16 * mib, limit(now))) / page * page
      if length == 0 { break }
      guard let ptr = mmap(nil, length, PROT_READ | PROT_WRITE, MAP_ANON | MAP_PRIVATE, -1, 0),
        ptr != MAP_FAILED else { return (touched, true) }
      held.append((ptr, length))
      for offset in stride(from: 0, to: length, by: page) {
        ptr.storeBytes(of: UInt8(1), toByteOffset: offset, as: UInt8.self)
      }
      touched += Int64(length)
    }
    return (touched, false)
  }
}

