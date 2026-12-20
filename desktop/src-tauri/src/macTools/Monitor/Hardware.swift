import AppKit
import IOKit

enum MacHardware {
  static func string(_ key: String) -> String? {
    var size = 0
    guard sysctlbyname(key, nil, &size, nil, 0) == 0, size > 1, size < 4096 else { return nil }
    var buffer = [CChar](repeating: 0, count: size)
    guard sysctlbyname(key, &buffer, &size, nil, 0) == 0 else { return nil }
    return String(cString: buffer).trimmingCharacters(in: .whitespaces)
  }

  private static func properties(_ service: String, key: String) -> [[String: Any]] {
    var iterator = io_iterator_t()
    guard IOServiceGetMatchingServices(0, IOServiceMatching(service), &iterator) == KERN_SUCCESS else { return [] }
    defer { IOObjectRelease(iterator) }
    var results: [[String: Any]] = []
    while true {
      let object = IOIteratorNext(iterator)
      if object == 0 { return results }
      defer { IOObjectRelease(object) }
      if let value = IORegistryEntryCreateCFProperty(object, key as CFString, nil, 0)?.takeRetainedValue() as? [String: Any] {
        results.append(value)
      }
    }
  }

  static func gpuLoad() -> Double? {
    properties("IOAccelerator", key: "PerformanceStatistics").compactMap { properties -> Double? in
      guard let value = (properties["Device Utilization %"] ?? properties["GPU Activity(%)"]) as? NSNumber,
        (0...100).contains(value.doubleValue) else { return nil }
      return value.doubleValue
    }.max()
  }

  struct Battery {
    var cycles: Int?
    var current: Int?
    var full: Int?
    var design: Int?
    var charged: Bool
    var connected: Bool
    var health: String? {
      guard let full, let design, full > 0, design > 0 else { return nil }
      return MacUnits.percent(Double(full) * 100 / Double(design))
    }
  }

  static func battery() -> Battery? {
    let device = IOServiceGetMatchingService(0, IOServiceMatching("AppleSmartBattery"))
    guard device != 0 else { return nil }
    defer { IOObjectRelease(device) }
    func property(_ key: String) -> Any? { IORegistryEntryCreateCFProperty(device, key as CFString, nil, 0)?.takeRetainedValue() }
    let data = property("BatteryData") as? [String: Any]
    func int(_ key: String) -> Int? { (property(key) ?? data?[key]) as? Int }
    let level = int("CurrentCapacity"), maxLevel = int("MaxCapacity")
    var percentage: Int?
    if let level, let maxLevel, maxLevel > 0 { percentage = min(100, max(0, level * 100 / maxLevel)) }
    return Battery(cycles: int("CycleCount"), current: percentage,
      full: int("NominalChargeCapacity") ?? int("AppleRawMaxCapacity") ?? int("FullChargeCapacity"),
      design: int("DesignCapacity"), charged: property("IsCharging") as? Bool == true, connected: property("ExternalConnected") as? Bool == true)
  }

  static func cpuDetails() -> String? {
    var cores: Int32 = 0
    var size = MemoryLayout.size(ofValue: cores)
    guard sysctlbyname("hw.physicalcpu", &cores, &size, nil, 0) == 0 && cores > 0 else { return nil }
    var frequency: UInt64 = 0
    size = MemoryLayout.size(ofValue: frequency)
    let speed = sysctlbyname("hw.cpufrequency", &frequency, &size, nil, 0) == 0 && frequency > 0
      ? String(format: " · %.2f GHz", Double(frequency) / 1e9) : ""
    return "\(cores) 核" + speed
  }

  struct GPU {
    let model: String
    let cores: Int?
    let vram: Int64?
    var memory: String? {
      #if arch(arm64)
      return "与处理器共用统一内存"
      #else
      return vram.map { MacUnits.size($0, binary: true) }
      #endif
    }
  }

  static func video() -> [GPU] {
    var iterator = io_iterator_t()
    guard IOServiceGetMatchingServices(0, IOServiceMatching("IOAccelerator"), &iterator) == KERN_SUCCESS else { return [] }
    defer { IOObjectRelease(iterator) }
    var rows = [GPU]()
    while true {
      let object = IOIteratorNext(iterator)
      if object == 0 { return rows }
      defer { IOObjectRelease(object) }
      func info(_ key: String) -> Any? { IORegistryEntrySearchCFProperty(object, kIOServicePlane, key as CFString,
        nil, IOOptionBits(kIORegistryIterateParents | kIORegistryIterateRecursively)) }
      let raw = info("model")
      let model = (raw as? Data).flatMap { String(data: $0, encoding: .utf8) }?.trimmingCharacters(in: .controlCharacters) ?? raw as? String
      let cores = info("gpu-core-count") as? Int
      let vram = (info("VRAM,totalMB") as? NSNumber)?.int64Value
      let capacity = vram.flatMap { (1...1_048_576).contains($0) ? $0 * 1_048_576 : nil }
      if let model, !model.isEmpty { rows.append(GPU(model: model, cores: cores, vram: capacity)) }
    }
  }
}

