import AppKit

@available(macOS 12, *)
enum IslandText {
  static func kinds(_ input: String) -> Set<String> {
    var types: Set<String> = ["text"]
    guard input.utf8.count <= 16384 else { return types }
    let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
    if CaptureCode(value: text).webURL != nil { types.insert("url") }
    if text.range(of: #"^#[0-9a-fA-F]{6}$"#, options: .regularExpression) != nil {
      types.insert("color")
    }
    if text.range(of: #"^([0-9]{10}|[0-9]{13})$"#, options: .regularExpression) != nil {
      types.insert("timestamp")
    }
    if text.range(of: #"^=?[0-9（）().+*/×÷% ^-]+$"#, options: .regularExpression) != nil,
      text.contains(where: { "+-*/×÷^%".contains($0) })
    {
      types.insert("formula")
    }
    if text.first == "{" || text.first == "[",
      (try? JSONSerialization.jsonObject(with: Data(text.utf8))) != nil
    {
      types.insert("json")
    }
    return types
  }

  static func qr(_ text: String) -> Data? {
    guard !text.isEmpty, text.utf8.count <= 2000,
      let code = CIFilter(name: "CIQRCodeGenerator", parameters: ["inputMessage": Data(text.utf8)])?
        .outputImage
    else { return nil }
    let image = code.transformed(by: .init(scaleX: 6, y: 6))
    let background = CIImage(color: .white).cropped(to: image.extent.insetBy(dx: -24, dy: -24))
    let result = image.composited(over: background)
    guard let frame = CIContext().createCGImage(result, from: result.extent) else { return nil }
    return CaptureImage.png(frame)
  }

  static func suggestions(_ input: String) -> [(String, String)] {
    let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
    let types = kinds(text)
    var items = [(String, String)]()
    if types.contains("color"), let n = Int(text.dropFirst(), radix: 16) {
      items.append(("RGB", "rgb(\(n >> 16), \((n >> 8) & 255), \(n & 255))"))
    }
    if types.contains("timestamp"), let t = Double(text) {
      items.append(
        (
          "本地时间",
          Date(timeIntervalSince1970: t / (text.count == 13 ? 1000 : 1)).formatted(
            date: .numeric, time: .standard)
        ))
    }
    if types.contains("json"), let object = try? JSONSerialization.jsonObject(with: Data(text.utf8))
    {
      for (label, format) in [("格式化", JSONSerialization.WritingOptions.prettyPrinted), ("紧凑", [])] {
        if let data = try? JSONSerialization.data(
          withJSONObject: object, options: [format, .sortedKeys]), data.count <= 65536
        {
          items.append((label, String(decoding: data, as: UTF8.self)))
        }
      }
    }
    return items
  }
}

@available(macOS 12, *)
@MainActor
final class IslandWorkspace: ObservableObject {
  struct Clip: Identifiable {
    let id = UUID()
    let text: String
    let files: Set<UUID>
    let expires: Date
  }
  @Published var group = 0
  @Published var groups = Array(repeating: [Clip](), count: 3)
  @Published var days = 1
  func select(_ owner: String) {
    groups = Array(repeating: [], count: 3)
    group = 0
    days = 1
  }
  func prune(_ now: Date = Date()) {
    for i in groups.indices where groups[i].contains(where: { $0.expires <= now }) {
      groups[i].removeAll { $0.expires <= now }
    }
  }
  @discardableResult func add(_ text: String, files: Set<UUID> = []) -> Bool {
    prune()
    guard !text.isEmpty || !files.isEmpty, text.utf16.count <= 4000, groups[group].count < 30 else {
      return false
    }
    groups[group].insert(
      Clip(text: text, files: files, expires: Date().addingTimeInterval(Double(days) * 86400)),
      at: 0)
    return true
  }
}
