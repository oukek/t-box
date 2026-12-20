import Foundation
import CryptoKit

/// Local preferences are scoped to a single Ark account. No paths, browser
/// contents or hardware samples are saved here.
struct MacPreferences {
  let key: String
  let defaults: UserDefaults

  init(owner: String, defaults: UserDefaults = .standard) {
    let digest = SHA256.hash(data: Data(owner.utf8)).map { String(format: "%02x", $0) }.joined()
    key = "ark.mac.tools." + digest + "."
    self.defaults = defaults
  }

  func flag(_ name: String) -> Bool { defaults.bool(forKey: key + name) }
  func set(_ name: String, _ value: Any?) { defaults.set(value, forKey: key + name) }
  func strings(_ name: String) -> [String]? { defaults.stringArray(forKey: key + name) }
  func integer(_ name: String) -> Int { defaults.integer(forKey: key + name) }

  struct Summary: Codable {
    let date: Date
    let count: Int
    let bytes: Int64
  }

  func recent(now: Date = Date()) -> [Summary] {
    guard let data = defaults.data(forKey: key + "summary"), let entries = try? JSONDecoder().decode([Summary].self, from: data),
          let start = Calendar.current.date(byAdding: .day, value: -6, to: Calendar.current.startOfDay(for: now)) else { return [] }
    return entries.filter { $0.date >= start && $0.date <= now }
  }

  func record(_ result: MacTrash.Result, now: Date = Date()) {
    guard !result.moved.isEmpty else { return }
    var entries = recent(now: now)
    let calendar = Calendar.current
    let last = entries.last.flatMap { calendar.isDate($0.date, inSameDayAs: now) ? entries.removeLast() : nil }
    entries.append(Summary(date: now, count: (last?.count ?? 0) + result.moved.count, bytes: (last?.bytes ?? 0) + result.bytes))
    if let data = try? JSONEncoder().encode(entries) { set("summary", data) }
  }
}

