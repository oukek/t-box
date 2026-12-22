import Foundation
import Combine

/// Requests are made only while the weather widget is visible.
@available(macOS 12, *)
@MainActor
final class IslandWeather: ObservableObject {
  typealias Place = IslandForecastSource.Place
  typealias Observation = IslandForecastSource.Observation
  @Published private(set) var places: [Place] = []
  @Published private(set) var weather: Observation?
  @Published private(set) var city: Place?
  @Published private(set) var message = ""
  @Published private(set) var busy = false
  private var task: Task<Void, Never>?
  private var retryAt = Date.distantPast
  private var key = ""
  private let defaults: UserDefaults
  private let session: URLSession
  init(defaults: UserDefaults = .standard, session: URLSession = .init(configuration: .ephemeral)) {
    self.defaults = defaults
    self.session = session
  }
  func select(_ owner: String?) {
    cancel()
    retryAt = .distantPast
    key = owner.map { "ark.island.weather." + IslandPreferences.namespace($0) } ?? ""
    weather = defaults.data(forKey: key + ".snapshot").flatMap { try? JSONDecoder().decode(Observation.self, from: $0) }
    city = defaults.data(forKey: key + ".city").flatMap { try? JSONDecoder().decode(Place.self, from: $0) }
    if city == nil || weather?.city != city || owner == nil { weather = nil }
    if owner == nil { city = nil }
  }
  func cancel() {
    task?.cancel()
    task = nil
    busy = false
    places = []
    message = ""
  }
  func search(_ query: String) {
    let name = String(query.trimmingCharacters(in: .whitespacesAndNewlines).prefix(60))
    guard !key.isEmpty, !name.isEmpty else { message = "请输入城市名"; return }
    cancel()
    busy = true
    task = Task { [weak self] in
      guard let self else { return }
      do {
        let result = try await IslandForecastSource.search(name)
        try Task.checkCancellation()
        places = result
        if places.isEmpty { message = "未找到城市，可以试试拼音或所在城市" }
      } catch {
        if Task.isCancelled { return }
        message = "未能查询城市，请检查网络后重试"
      }
      busy = false
    }
  }
  func choose(_ place: Place?) {
    guard !key.isEmpty else { return }
    cancel()
    city = place
    retryAt = .distantPast
    weather = nil
    defaults.removeObject(forKey: key + ".snapshot")
    if let place {
      defaults.set(try? JSONEncoder().encode(place), forKey: key + ".city")
      refresh(force: true)
    } else { defaults.removeObject(forKey: key + ".city") }
  }
  func refresh(force: Bool = false) {
    guard let city, !key.isEmpty, !busy, force || (places.isEmpty && retryAt <= Date()) else { return }
    if let weather, weather.expires > Date() {
      if force { message = "当前已是最新预报" }
      return
    }
    cancel()
    busy = true
    task = Task { [weak self] in
      guard let self else { return }
      do {
        let next = try await IslandForecastSource.fetch(city, cached: weather, session: session)
        try Task.checkCancellation()
        weather = next
        retryAt = .distantPast
        defaults.set(try? JSONEncoder().encode(next), forKey: key + ".snapshot")
      } catch {
        if Task.isCancelled { return }
        retryAt = Date(timeIntervalSinceNow: 90)
        message = weather == nil ? "天气暂时不可用" : "更新失败，正在显示上次结果"
      }
      busy = false
    }
  }
}
