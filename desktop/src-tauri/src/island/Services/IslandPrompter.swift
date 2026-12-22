@preconcurrency import AVFoundation
@preconcurrency import Speech
import Combine

struct IslandScript: Codable, Equatable, Identifiable {
  let id: UUID
  var text: String
  var title: String { String(text.split(whereSeparator: \.isNewline).first?.prefix(40) ?? "未命名稿件") }
  static let maximum = 20000

  static func normalized(_ text: String) -> String {
    text.lowercased().filter { $0.isLetter || $0.isNumber }
  }
  /// Partial recognition can rephrase earlier words. Only advance on a suffix match
  /// near the current position. Repeated passages further down the page must not skip a section.
  static func follow(_ words: String, in text: String, after fraction: Double) -> Double? {
    let script = normalized(text)
    let phrase = normalized(words)
    guard !script.isEmpty, phrase.count >= 4 else { return nil }
    let current = Int(Double(script.count) * max(0, min(1, fraction)))
    let start = max(0, current - 32)
    let window = String(script.dropFirst(start).prefix(400))
    for length in [16, 10, 6, 4] where phrase.count >= length {
      if let match = window.range(of: String(phrase.suffix(length))) {
        let offset = start + window.distance(from: window.startIndex, to: match.upperBound)
        return max(fraction, min(1, Double(offset) / Double(script.count)))
      }
    }
    return nil
  }
}

@available(macOS 12, *)
@MainActor
final class IslandPrompter: ObservableObject {
  @Published private(set) var scripts: [IslandScript] = []
  @Published var selected: UUID?
  @Published var draft = ""
  @Published var editing = false
  @Published var speed = 32.0
  @Published var fontSize = 28.0
  @Published var playing = false
  @Published var position = 0.0
  @Published var speech = false
  @Published var waiting = false
  @Published var message = ""
  @Published var permission = ""
  private var destination: URL?
  private var token = UUID()
  private var input: AVAudioEngine?
  private var speechTask: SFSpeechRecognitionTask?
  private var recognition: SFSpeechAudioBufferRecognitionRequest?
  private var recognizer: SFSpeechRecognizer?
  var current: IslandScript? { scripts.first { $0.id == selected } }

  func select(_ owner: String?, directory: URL? = nil) {
    stop()
    scripts = []
    destination = nil
    editing = false
    draft = ""
    selected = nil
    position = 0
    message = ""
    permission = ""
    guard let owner else { return }
    let root = directory ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
      .appendingPathComponent(Bundle.main.bundleIdentifier ?? "Ark")
    let file = root.appendingPathComponent("Island/Scripts/" + IslandPreferences.namespace(owner) + "/scripts.json")
    destination = file
    guard FileManager.default.fileExists(atPath: file.path) else { return }
    guard let bytes = try? Data(contentsOf: file), bytes.count < 5_000_000,
      let list = try? JSONDecoder().decode([IslandScript].self, from: bytes), list.count <= 20 else {
      destination = nil
      message = "本机稿件库不可读，原文件已保留"
      return
    }
    scripts = list
  }

  func edit(_ id: UUID? = nil) {
    stop()
    selected = id
    draft = current?.text ?? ""
    editing = true
    message = ""
  }
  func save() {
    let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty, text.count <= IslandScript.maximum else { message = "请输入 1 至 20000 个字符"; return }
    let item = IslandScript(id: selected ?? UUID(), text: text)
    let next = [item] + scripts.filter { $0.id != item.id }
    guard next.count <= 20 else { message = "本机最多保存 20 篇稿件"; return }
    guard store(next) else { return }
    selected = item.id
    draft = ""
    editing = false
    position = 0
  }
  func remove(_ id: UUID) {
    if store(scripts.filter { $0.id != id }), selected == id { selected = nil; stop() }
  }
  private func store(_ values: [IslandScript]) -> Bool {
    guard let destination else { return false }
    do {
      var parent = destination.deletingLastPathComponent()
      try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
      var flags = URLResourceValues()
      flags.isExcludedFromBackup = true
      try? parent.setResourceValues(flags)
      try JSONEncoder().encode(values).write(to: destination, options: .atomic)
      scripts = values
      message = ""
      return true
    } catch { message = "未能写入本机稿件库"; return false }
  }
  func stop() {
    token = UUID()
    playing = false
    waiting = false
    speech = false
    if let input {
      input.stop()
      input.inputNode.removeTap(onBus: 0)
    }
    input = nil
    recognition?.endAudio()
    recognition = nil
    speechTask?.cancel()
    speechTask = nil
    recognizer = nil
  }

  func followVoice() {
    stop()
    message = ""
    permission = ""
    guard let text = current?.text else { return }
    let locale = text.range(of: #"[\p{Han}]"#, options: .regularExpression) == nil ? "en-US" : "zh-CN"
    guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: locale)),
      recognizer.supportsOnDeviceRecognition, recognizer.isAvailable else {
      message = "本机暂不支持此语言的离线识别，可用定速滚动"
      return
    }
    waiting = true
    let ticket = token
    SFSpeechRecognizer.requestAuthorization { [weak self] authorization in
      Task { @MainActor [weak self] in
        guard let self, ticket == self.token else { return }
        guard authorization == .authorized else {
          self.waiting = false; self.permission = "speech"; self.message = "请允许方舟使用语音识别"; return
        }
        let allowed = await AVCaptureDevice.requestAccess(for: .audio)
        guard self.token == ticket else { return }
        self.waiting = false
        guard allowed else { self.permission = "microphone"; self.message = "请允许方舟使用麦克风"; return }
        self.begin(recognizer, script: text, ticket: ticket)
      }
    }
  }

  private func begin(_ service: SFSpeechRecognizer, script: String, ticket: UUID) {
    let engine = AVAudioEngine()
    let source = engine.inputNode
    let format = source.outputFormat(forBus: 0)
    guard format.sampleRate > 0, format.channelCount > 0 else { message = "没有可用的麦克风"; return }
    let request = SFSpeechAudioBufferRecognitionRequest()
    request.requiresOnDeviceRecognition = true
    request.shouldReportPartialResults = true
    recognition = request
    recognizer = service
    input = engine
    source.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in request.append(buffer) }
    do {
      engine.prepare()
      try engine.start()
      speech = true
      speechTask = service.recognitionTask(with: request) { [weak self] result, error in
        let words = result?.bestTranscription.formattedString
        let finished = error != nil || result?.isFinal == true
        DispatchQueue.main.async { [weak self] in
          guard let self, self.token == ticket else { return }
          if let words, let next = IslandScript.follow(words, in: script, after: self.position) {
            self.position = next
          }
          if finished {
            self.stop()
            self.message = error == nil ? "跟读已结束" : "跟读已暂停，可重新开启或使用定速滚动"
          }
        }
      }
    } catch {
      stop()
      message = "无法启动麦克风，可用定速滚动"
    }
  }
}
