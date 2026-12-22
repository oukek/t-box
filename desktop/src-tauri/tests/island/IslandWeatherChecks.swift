import Foundation
import CoreLocation

private final class IslandWeatherResponse: URLProtocol {
  static let lock = NSLock()
  static var requests = 0
  override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "api.met.no" }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func startLoading() {
    Self.lock.lock()
    Self.requests += 1
    Self.lock.unlock()
    let url = request.url!
    precondition(request.value(forHTTPHeaderField: "User-Agent")?.contains("tboxos.cn") == true)
    precondition(!url.absoluteString.contains("user") && url.query?.contains("31.23") == true)
    if url.query?.contains("121.5") == true {
      client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
      return
    }
    let modified = request.value(forHTTPHeaderField: "If-Modified-Since") != nil
    let result = HTTPURLResponse(url: url, statusCode: modified ? 304 : 200, httpVersion: nil, headerFields: [
      "Last-Modified": "Tue, 15 Dec 2026 21:00:00 GMT",
    ])!
    client?.urlProtocol(self, didReceive: result, cacheStoragePolicy: .notAllowed)
    if !modified {
      let rows: [[String: Any]] = [12.0, 19.2, 8.2].enumerated().map { i, value in
        ["time": ISO8601DateFormatter().string(from: Date(timeIntervalSinceNow: Double(i * 3600) - 10)),
         "data": ["instant": ["details": ["air_temperature": value]], "next_1_hours": ["summary": ["symbol_code": "clearsky_day"]]]]
      }
      let data = try! JSONSerialization.data(withJSONObject: ["properties": ["timeseries": rows]])
      client?.urlProtocol(self, didLoad: data)
    }
    client?.urlProtocolDidFinishLoading(self)
  }
  override func stopLoading() {}
  static var count: Int {
    lock.lock()
    defer { lock.unlock() }
    return requests
  }
}

extension IslandChecks {
  @MainActor static func weather() async throws {
    let suite = "island.forecast.tests." + UUID().uuidString
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [IslandWeatherResponse.self]
    let session = URLSession(configuration: config)
    let weather = IslandWeather(defaults: defaults, session: session)
    let city = IslandWeather.Place("上海", label: "上海市", coordinate: .init(latitude: 31.230525, longitude: 121.473667))!
    let other = IslandWeather.Place("其他", label: "其他", coordinate: .init(latitude: 31.230525, longitude: 121.501))!
    let owner = "user:" + UUID().uuidString
    weather.select(owner)
    weather.choose(city)
    try await until("Weather response") { !weather.busy }
    let report = weather.weather!
    precondition(report.value == 12 && report.high == 19.2 && report.low == 8.2 && report.description.0 == "晴")
    weather.refresh(force: true)
    precondition(!weather.busy && IslandWeatherResponse.count == 1)
    var stale = report
    stale.expires = Date.distantPast
    let reused = try await IslandForecastSource.fetch(city, cached: stale, session: session)
    precondition(IslandWeatherResponse.count == 2 && reused.expires > Date() && reused.value == report.value)
    weather.select(owner + "-b")
    precondition(weather.city == nil && weather.weather == nil)
    weather.choose(other)
    try await until("Offline forecast") { !weather.busy }
    precondition(weather.weather == nil && !weather.message.isEmpty)
    weather.refresh()
    precondition(!weather.busy && IslandWeatherResponse.count == 3)
    weather.choose(city)
    weather.select(owner + "-c")
    try await wait(100)
    precondition(weather.weather == nil && weather.city == nil && weather.message.isEmpty)
    weather.select(owner)
    precondition(weather.weather?.city == city)
    weather.choose(nil)
    weather.select(owner)
    precondition(weather.weather == nil && weather.city == nil)
    print("✓ Forecast TTL, HTTP 304, offline backoff, account change, late replies and clearing a city")
    if CommandLine.arguments.contains("--network") {
      let live = IslandWeather(defaults: defaults)
      live.select(owner)
      live.search("上海")
      try await until("Explicit Shanghai geocoding") { !live.busy }
      guard let place = live.places.first else { throw NSError(domain: "System geocoding: " + live.message, code: 1) }
      live.choose(place)
      try await until("Live city forecast") { !live.busy }
      guard let data = live.weather else { throw NSError(domain: "Weather: " + live.message, code: 1) }
      print("✓ Interactive city search and HTTPS forecast: \(place.label) · \(data.description.0) · \(data.value) °C")
    }
  }
}
