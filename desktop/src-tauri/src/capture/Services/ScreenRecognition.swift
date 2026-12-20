import Foundation
import Vision

struct CaptureCode: Equatable {
  let value: String
  var webURL: URL? {
    // Only an explicit user click can open a regular web URL. Display the actual host.
    guard !value.contains(where: { $0.isWhitespace || $0.isNewline }),
          let url = URL(string: value), let scheme = url.scheme?.lowercased(),
          ["http", "https"].contains(scheme), url.user == nil, url.password == nil,
          let host = url.host, !host.isEmpty else { return nil }
    return url
  }
}

enum RecognitionResult {
  case text(String)
  case codes([CaptureCode])
  case failed(String)
}

final class ScreenRecognition {
  private let queue = DispatchQueue(label: "cn.tboxos.capture.vision", qos: .userInitiated)
  private var active: VNRequest?
  private var generation = 0

  private(set) var page = RecognizedPage(blocks: [])

  func cancel() {
    generation &+= 1
    active?.cancel()
    active = nil
    page = RecognizedPage(blocks: [])
  }

  func start(image: CGImage, state: CaptureDocument.State, qr: Bool, completion: @escaping (RecognitionResult) -> Void) {
    cancel()
    let request: VNRequest = qr ? VNDetectBarcodesRequest() : VNRecognizeTextRequest()
    active = request
    let ticket = generation
    queue.async { [weak self] in
      var recognized = RecognizedPage(blocks: [])
      let result = Self.recognize(image: image, state: state, request: request) { recognized = $0 }
      let page = recognized
      DispatchQueue.main.async { [weak self] in
        guard let self, self.generation == ticket else { return }
        self.active = nil
        self.page = page
        completion(result)
      }
    }
  }

  func refineTable(_ first: RecognizedPage, image: CGImage, state: CaptureDocument.State,
                   completion: @escaping (RecognizedPage) -> Void) {
    let request = VNRecognizeTextRequest()
    let ticket = generation
    active = request
    queue.async { [weak self] in
      let result = TableDigitRecovery.recover(first, image: image, state: state, request: request)
      DispatchQueue.main.async { [weak self] in
        guard let self, self.generation == ticket, self.active === request else { return }
        self.active = nil
        self.page = result
        completion(result)
      }
    }
  }

  // Keep Vision on the same language model when revisiting individual cells.
  // A second locale can take over a minute to load on first use.
  static func configure(_ text: VNRecognizeTextRequest, correction: Bool) throws {
    text.recognitionLevel = .accurate
    text.usesLanguageCorrection = correction
    let languages: [String]
    if #available(macOS 12, *) { languages = try text.supportedRecognitionLanguages() }
    else { languages = try VNRecognizeTextRequest.supportedRecognitionLanguages(for: .accurate, revision: text.revision) }
    let preferred = ["zh-Hans", "en-US", "zh-Hant"].filter(languages.contains)
    if !preferred.isEmpty { text.recognitionLanguages = preferred }
  }

  static func recognize(image: CGImage, state: CaptureDocument.State, request: VNRequest, page: ((RecognizedPage) -> Void)? = nil) -> RecognitionResult {
    let crop = state.selection
    guard let safe = PrivacyRenderer.render(image, crop: crop, marks: state.marks, recognition: true) else {
      return .failed("选区过大，请缩小范围后重试")
    }
    let masks = state.marks.filter { $0.tool.privacy }.map { $0.bounds.expanded($0.scale * 3) }
    func visible(_ observation: VNDetectedObjectObservation) -> Bool {
      let box = observation.boundingBox
      let region = CGRect(x: crop.minX + box.minX * crop.width, y: crop.minY + (1 - box.maxY) * crop.height,
                          width: box.width * crop.width, height: box.height * crop.height)
      return !masks.contains { $0.intersects(region) }
    }
    do {
      if let qr = request as? VNDetectBarcodesRequest { qr.symbologies = [.qr] }
      if let text = request as? VNRecognizeTextRequest {
        try configure(text, correction: true)
      }
      try VNImageRequestHandler(cgImage: safe, orientation: .up, options: [:]).perform([request])
      if let qr = request as? VNDetectBarcodesRequest {
        var seen = Set<String>()
        let results = (qr.results ?? []).filter(visible).compactMap(\.payloadStringValue)
          .filter { !$0.isEmpty && seen.insert($0).inserted }.map { CaptureCode(value: $0) }
        return .codes(results)
      }
      let lines = ((request as? VNRecognizeTextRequest)?.results ?? []).filter(visible)
      let document = RecognizedPage(blocks: lines.compactMap { item in
        guard let candidate = item.topCandidates(1).first else { return nil }
        let box = item.boundingBox
        let rect = CGRect(x: crop.minX + box.minX * crop.width, y: crop.minY + (1 - box.maxY) * crop.height,
                          width: box.width * crop.width, height: box.height * crop.height)
        return RecognizedBlock(text: candidate.string, rect: rect, confidence: candidate.confidence)
      })
      page?(document)
      return .text(document.text)
    } catch { return .failed("本机识别失败，请调整选区后重试") }
  }
}
