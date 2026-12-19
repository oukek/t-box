import Foundation

/// A one-shot, cookie-free GET. Even approved hosts cannot redirect the
/// request to a different endpoint or make the launcher buffer a large reply.
final class PluginNetwork: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
  static func allowed(_ value: String, domains: [String]) -> URL? {
    guard value.utf8.count < 2048, let parts = URLComponents(string: value),
      parts.scheme == "https", let host = parts.host, domains.contains(host),
      parts.user == nil, parts.password == nil, parts.port == nil || parts.port == 443,
      parts.fragment == nil, let url = parts.url, url.host == host else { return nil }
    return url
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                  newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
    completionHandler(nil)
  }

  @available(macOS 12, *)
  func get(_ url: URL) async throws -> String {
    let config = URLSessionConfiguration.ephemeral
    config.httpCookieStorage = nil
    config.urlCredentialStorage = nil
    config.urlCache = nil
    config.timeoutIntervalForRequest = 7
    config.timeoutIntervalForResource = 10
    let session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
    defer { session.invalidateAndCancel() }
    let (bytes, response) = try await session.bytes(from: url)
    guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
      throw LauncherPluginError.message("未获取到有效响应")
    }
    var data = Data()
    for try await byte in bytes {
      if data.count >= 32768 { throw LauncherPluginError.message("网络返回内容超过 32 KB") }
      data.append(byte)
    }
    guard let text = String(data: data, encoding: .utf8) else { throw LauncherPluginError.message("只支持 UTF-8 文本响应") }
    return text
  }
}
