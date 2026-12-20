import Foundation
import IOKit

/// A read-only connection. Neither key names nor SMC operations come from web content.
/// Sensor names and availability differ by chip, enclosure and operating system.
final class MacSensors {
  struct Reading {
    var cpu: Double?
    var fans: [Int] = []
    var fanless = false
  }

  private var connection = io_connect_t()
  private var temperatureKeys: [String]?
  private var lastAttempt: TimeInterval = -.infinity
  private var metadata: [String: (Int, UInt32)] = [:]

  deinit { close() }

  func close() {
    if connection != 0 { IOServiceClose(connection) }
    connection = 0
    lastAttempt = -.infinity
    metadata.removeAll()
    temperatureKeys = nil
  }

  private func connect() -> Bool {
    if connection != 0 { return true }
    let now = ProcessInfo.processInfo.systemUptime
    guard now - lastAttempt > 45 else { return false }
    lastAttempt = now
    let service = IOServiceGetMatchingService(0, IOServiceMatching("AppleSMC"))
    guard service != 0 else { return false }
    defer { IOObjectRelease(service) }
    var port = io_connect_t()
    guard IOServiceOpen(service, mach_task_self_, 0, &port) == KERN_SUCCESS else { return false }
    connection = port
    return true
  }

  static func code(_ name: String) -> UInt32 {
    name.utf8.reduce(UInt32(0)) { $0 << 8 | UInt32($1) }
  }

  // SMCKeyData is an 80-byte structure on both supported ABIs. Explicitly encode
  // the fields instead of relying on a Swift struct's layout.
  private func request(_ key: String, length: Int? = nil) -> [UInt8]? {
    guard key.utf8.count == 4, connection != 0 else { return nil }
    var input = [UInt8](repeating: 0, count: 80)
    var output = input
    var count = output.count
    input.withUnsafeMutableBytes { bytes in
      bytes.storeBytes(of: Self.code(key), toByteOffset: 0, as: UInt32.self)
      bytes.storeBytes(of: UInt32(length ?? 0), toByteOffset: 28, as: UInt32.self)
    }
    input[42] = length == nil ? 9 : 5 // read key metadata or read bytes
    let result = input.withUnsafeBytes { source in
      output.withUnsafeMutableBytes { destination in
        IOConnectCallStructMethod(connection, 2, source.baseAddress, source.count, destination.baseAddress, &count)
      }
    }
    guard result == KERN_SUCCESS, count == 80, output[40] == 0 else { return nil }
    return output
  }

  static func decode(_ type: UInt32, bytes: [UInt8]) -> Double? {
    let n: Double
    switch (type, bytes.count) {
    case (code("flt "), 4):
      let bits = bytes.reversed().reduce(UInt32(0)) { ($0 << 8) | UInt32($1) }
      n = Double(Float(bitPattern: bits))
    case (code("sp78"), 2): n = Double(Int8(bitPattern: bytes[0])) + Double(bytes[1]) / 256
    case (code("fpe2"), 2): n = Double(Int(bytes[0]) * 256 + Int(bytes[1])) / 4
    case (code("ui8 "), 1): n = Double(bytes[0])
    case (code("ui16"), 2): n = Double(Int(bytes[0]) * 256 + Int(bytes[1]))
    default: return nil
    }
    return n.isFinite ? n : nil
  }

  private func read(_ key: String) -> Double? {
    if metadata[key] == nil {
      guard let info = request(key) else { return nil }
      let length = Int(info[28])
      let type = info[32..<36].reversed().reduce(UInt32(0)) { ($0 << 8) | UInt32($1) }
      guard (1...4).contains(length) else { return nil }
      metadata[key] = (length, type)
    }
    guard let (length, type) = metadata[key], let reply = request(key, length: length) else { return nil }
    return Self.decode(type, bytes: Array(reply[48..<(48 + length)]))
  }

  private static let candidates: [String] = {
    #if arch(arm64)
    // Performance and efficiency core sensor families. Don't substitute a
    // battery, enclosure or SSD sensor when a chip isn't supported.
    return ["Tp01","Tp05","Tp09","Tp0D","Tp0H","Tp0L","Tp0P","Tp0T","Tp0X","Tp0b",
            "Tp0f","Tp0j","Tp0n","Tp0r","Tp0v","Tp0z","Tp1h","Tp1t","Tp1p","Tp1l",
            "Tp1d","Tp1X","Tp1T","Tp1P","Tp1L","Tp1H","Tp1D","Tp19","Tp15","Tp11",
            "Te05","Te0L","Te0P","Te0S","Te0D","Te0H","Te09","Te01","Te0X",
            "TC0P","TC0D","TC0E","TC0F"]
    #else
    return ["TC0P","TC0D","TC0E","TC0F","TC0H","TC0C","TC1C","TC2C","TC3C","TC4C","TC5C"]
    #endif
  }()

  func sample() -> Reading {
    guard connect() else { return Reading() }
    var answer = Reading()
    if let count = read("FNum"), (0...10).contains(count) {
      answer.fanless = count == 0
      for i in 0..<Int(count) {
        if let speed = read("F\(i)Ac"), (0...20000).contains(speed) {
          answer.fans.append(Int(speed.rounded()))
        }
      }
    }
    let values = (temperatureKeys ?? Self.candidates).compactMap { key -> (String, Double)? in
      guard let value = read(key), (5...125).contains(value) else { return nil }
      return (key, value)
    }
    if !values.isEmpty {
      temperatureKeys = values.map(\.0)
      answer.cpu = values.map(\.1).reduce(0,+) / Double(values.count)
    } else {
      temperatureKeys = []
    }
    if !answer.fanless && answer.fans.isEmpty && answer.cpu == nil {
      close()
      lastAttempt = ProcessInfo.processInfo.systemUptime
    }
    return answer
  }
}

