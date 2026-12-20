import Foundation

typealias TranslationRequest = (String, String, String, @escaping (Any?) -> Void) -> Void

@available(macOS 12, *)
@MainActor
final class CaptureTranslation: ObservableObject {
  static let languages = [("zh-Hans", "简中"), ("zh-Hant", "繁中"), ("en", "英语"), ("ja", "日语"), ("ko", "韩语"),
                          ("fr", "法语"), ("de", "德语"), ("es", "西语"), ("id", "印尼语")]
  @Published var source = "" { didSet { if oldValue != source { changed() } } }
  @Published var target = "zh-Hans" { didSet { if oldValue != target { changed() } } }
  @Published var response = ""
  @Published var status = ""
  @Published var available = false
  @Published var busy = false
  private var id = UUID().uuidString
  private var activeID: String?
  private var sequence = 0
  private let request: TranslationRequest?
  var valid: Bool { !source.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && source.utf16.count <= 4000 }

  init(_ request: TranslationRequest?) { self.request = request }

  func cancel() {
    sequence &+= 1
    if let activeID { request?("cancelTranslation", activeID, "") { _ in } }
    activeID = nil
    busy = false
  }

  private func changed() {
    if busy && available { cancel() }
    id = UUID().uuidString
    response = ""
    if available { status = "" }
  }

  func check() { send(preflight: true) }
  func translate() {
    guard available, valid else { return }
    send(preflight: false)
  }

  private func send(preflight: Bool) {
    guard !busy else { return }
    guard let request else { status = "翻译服务暂不可用"; return }
    let body: String
    if preflight { body = "" }
    else {
      guard let data = try? JSONSerialization.data(withJSONObject: ["text": source, "target": target]),
            let text = String(data: data, encoding: .utf8) else { return }
      body = text
    }
    sequence &+= 1
    let ticket = sequence
    busy = true
    activeID = id
    status = preflight ? "正在检查翻译服务…" : "正在翻译…"
    request("captureTranslation", id, body) { [weak self] raw in
      guard let self, ticket == self.sequence else { return }
      self.activeID = nil
      self.busy = false
      let result = raw as? [String: Any]
      if preflight, result?["available"] as? Bool == true {
        self.available = true
        self.status = ""
      } else if !preflight, let text = result?["translation"] as? String, !text.isEmpty {
        self.response = text
        self.status = ""
      } else {
        switch result?["error"] as? String {
        case "login": self.available = false; self.status = "请先登录方舟，再使用翻译。"
        case "quota": self.available = false; self.status = "当前额度不足或单次用量超限。可先复制原文。"
        case "pending": self.status = "仍在处理中，稍后点翻译取回结果。"
        case "unconfirmed": self.status = "无法取回译文，未重复提交。请先核对用量，修改原文或语言将作为新翻译处理。"
        case "failed":
          self.id = UUID().uuidString
          self.status = "本次翻译未完成。可检查原文后重新翻译。"
        default: self.status = "暂时无法连接翻译服务，请检查网络后重试。"
        }
      }
    }
  }
}
