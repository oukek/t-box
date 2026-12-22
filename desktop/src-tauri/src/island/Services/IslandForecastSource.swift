import Foundation
import CoreLocation
import MapKit

/// No location manager or GPS access. Only a user-selected place, rounded to 0.01°,
/// is used for the forecast. A query is sent to Apple's geocoder only on explicit search.
@available(macOS 12, *)
enum IslandForecastSource {
  struct Place: Codable, Equatable, Identifiable {
    let name: String
    let label: String
    let latitude: Double
    let longitude: Double
    var id: String { "\(latitude),\(longitude)" }
    init?(_ name: String?, label: String?, coordinate: CLLocationCoordinate2D?) {
      guard let name, !name.isEmpty, let coordinate, CLLocationCoordinate2DIsValid(coordinate) else { return nil }
      self.name = String(name.prefix(60))
      self.label = String((label ?? name).prefix(120))
      self.latitude = (coordinate.latitude * 100).rounded() / 100
      self.longitude = (coordinate.longitude * 100).rounded() / 100
    }
  }
  struct Observation: Codable {
    let city: Place
    let value: Double
    let high: Double
    let low: Double
    let symbol: String
    let date: Date
    var expires: Date
    let modified: String?
    var description: (String, String) {
      let night = symbol.hasSuffix("_night")
      if symbol.contains("thunder") { return ("雷雨", "cloud.bolt.rain.fill") }
      if symbol.contains("snow") || symbol.contains("sleet") { return ("雨雪", "cloud.snow.fill") }
      if symbol.contains("rain") { return ("有雨", "cloud.rain.fill") }
      if symbol.contains("fog") { return ("雾", "cloud.fog.fill") }
      if symbol.contains("clear") { return ("晴", night ? "moon.stars.fill" : "sun.max.fill") }
      if symbol == "cloudy" { return ("阴", "cloud.fill") }
      return ("多云", night ? "cloud.moon.fill" : "cloud.sun.fill")
    }
  }

  @MainActor static func search(_ name: String) async throws -> [Place] {
    let locale = Locale(identifier: "zh-CN")
    let found: [Place]
    #if compiler(>=6.2)
    if #available(macOS 26, *) {
      guard let request = MKGeocodingRequest(addressString: name) else { return [] }
      request.preferredLocale = locale
      found = try await request.mapItems.compactMap {
        Place($0.addressRepresentations?.cityName ?? $0.name, label: $0.addressRepresentations?.cityWithContext(.full),
              coordinate: $0.location.coordinate)
      }
    } else { found = try await legacy(name, locale) }
    #else
    found = try await legacy(name, locale)
    #endif
    var used = Set<String>()
    return Array(found.filter { used.insert($0.id).inserted }.prefix(5))
  }
  @available(macOS, introduced: 12, obsoleted: 26)
  @MainActor private static func legacy(_ name: String, _ locale: Locale) async throws -> [Place] {
    let items = try await CLGeocoder().geocodeAddressString(name, in: nil, preferredLocale: locale)
    return items.compactMap { item in
      let title = item.locality ?? item.name
      let label = [title, item.administrativeArea, item.country].compactMap { $0 }.joined(separator: " · ")
      return Place(title, label: label, coordinate: item.location?.coordinate)
    }
  }

  private struct Forecast: Decodable {
    struct Properties: Decodable { let timeseries: [Hour] }
    struct Hour: Decodable { let time: Date; let data: Point }
    struct Point: Decodable { let instant: Instant; let next_1_hours: Interval? }
    struct Instant: Decodable { let details: Temperature }
    struct Temperature: Decodable { let air_temperature: Double }
    struct Interval: Decodable { let summary: Summary }
    struct Summary: Decodable { let symbol_code: String }
    let properties: Properties
  }

  static func fetch(_ city: Place, cached: Observation?, session: URLSession, now: Date = Date()) async throws -> Observation {
    var parts = URLComponents(string: "https://api.met.no/weatherapi/locationforecast/2.0/compact")!
    parts.queryItems = [.init(name: "lat", value: String(city.latitude)), .init(name: "lon", value: String(city.longitude))]
    guard let url = parts.url else { throw URLError(.badURL) }
    var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
    let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "1.0"
    request.setValue("TBox-Desktop/\(version) (+https://tboxos.cn)", forHTTPHeaderField: "User-Agent")
    let previous = cached?.city == city ? cached : nil
    if let old = previous, old.expires > now { return old }
    request.setValue(previous?.modified, forHTTPHeaderField: "If-Modified-Since")
    let (data, result) = try await session.data(for: request)
    try Task.checkCancellation()
    guard let response = result as? HTTPURLResponse, response.url?.host == url.host, response.url?.scheme == "https",
      data.count < 1_000_000 else { throw URLError(.badServerResponse) }
    let format = DateFormatter()
    format.locale = Locale(identifier: "en_US_POSIX")
    format.timeZone = TimeZone(secondsFromGMT: 0)
    format.dateFormat = "EEE, dd MMM yyyy HH:mm:ss z"
    let expiry = response.value(forHTTPHeaderField: "Expires").flatMap(format.date(from:)) ?? now.addingTimeInterval(1800)
    let expires = max(expiry, now.addingTimeInterval(900))
    if response.statusCode == 304, var old = previous {
      old.expires = expires
      return old
    }
    guard response.statusCode == 200 else { throw URLError(.badServerResponse) }
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = .iso8601
    let hours = try decoder.decode(Forecast.self, from: data).properties.timeseries.filter {
      $0.time > now.addingTimeInterval(-3600) && $0.time <= now.addingTimeInterval(23 * 3600)
    }
    let values = hours.map(\.data.instant.details.air_temperature)
    guard let hour = hours.first, let symbol = hour.data.next_1_hours?.summary.symbol_code,
          let low = values.min(), let high = values.max(), low >= -150, high <= 150 else {
      throw URLError(.cannotParseResponse)
    }
    return Observation(city: city, value: hour.data.instant.details.air_temperature, high: high, low: low,
      symbol: symbol, date: now, expires: expires, modified: response.value(forHTTPHeaderField: "Last-Modified"))
  }
}
