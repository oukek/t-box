import Foundation

struct MacNetworkApp: Identifiable {
  let id: String
  let traffic: MacTraffic

  static func sample() async throws -> [Self] {
    try decode(await MacSystemQuery.traffic.run())
  }

  // nettop emits one header per sample. Ignore missing rows and reset counters
  // instead of reporting a process lifetime's traffic as the current rate.
  static func decode(_ data: Data) throws -> [Self] {
    var snapshots = [[String: MacTraffic]]()
    for line in String(decoding: data, as: UTF8.self).split(whereSeparator: \.isNewline) {
      var parts = line.split(separator: ",", omittingEmptySubsequences: false)
      if parts.last == "" { parts.removeLast() }
      guard parts.count >= 3 else { continue }
      if parts.suffix(2) == ["bytes_in", "bytes_out"] { snapshots.append([:]); continue }
      guard !snapshots.isEmpty, let tx = Int64(parts.removeLast()), let rx = Int64(parts.removeLast()), tx >= 0, rx >= 0 else { continue }
      snapshots[snapshots.count - 1][parts.joined(separator: ",")] = .init(incoming: rx, outgoing: tx)
    }
    guard snapshots.count == 2 else { throw MacSystemQuery.Failure.invalid }
    return snapshots[1].compactMap { key, value -> Self? in
      guard let first = snapshots[0][key], value.incoming >= first.incoming, value.outgoing >= first.outgoing, value != first else { return nil }
      return .init(id: key, traffic: .init(incoming: value.incoming - first.incoming, outgoing: value.outgoing - first.outgoing))
    }.sorted { Double($0.traffic.incoming) + Double($0.traffic.outgoing) > Double($1.traffic.incoming) + Double($1.traffic.outgoing) }
  }
}

struct MacQuality {
  let down: Double
  let up: Double
  let latency: Double?
  let responsiveness: Double?

  static func decode(_ data: Data) throws -> Self {
    let object = try JSONSerialization.jsonObject(with: data) as? [String: Any]
    func number(_ key: String) -> Double? {
      guard let value = (object?[key] as? NSNumber)?.doubleValue, value.isFinite, value >= 0 else { return nil }
      return value
    }
    guard let down = number("dl_throughput"), let up = number("ul_throughput") else { throw MacSystemQuery.Failure.invalid }
    return .init(down: down / 1_000_000, up: up / 1_000_000,
                 latency: number("base_rtt"), responsiveness: number("responsiveness") ?? number("rpm"))
  }
}

