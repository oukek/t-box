import Foundation
import CryptoKit

final class CaptureSettings {
  let account: String
  private let defaults: UserDefaults
  init(owner: String, defaults: UserDefaults = .standard) {
    self.account = SHA256.hash(data: Data(owner.utf8)).map { String(format: "%02x", $0) }.joined()
    self.defaults = defaults
  }

  private func key(_ name: String) -> String { "ark.capture." + account + "." + name }
  var smart: Bool {
    get { defaults.object(forKey: key("smart")) as? Bool ?? true }
    set { defaults.set(newValue, forKey: key("smart")) }
  }
  var thumbnail: Bool {
    get { defaults.object(forKey: key("thumbnail")) as? Bool ?? true }
    set { defaults.set(newValue, forKey: key("thumbnail")) }
  }
  var history: Bool {
    get { defaults.bool(forKey: key("history")) }
    set { defaults.set(newValue, forKey: key("history")) }
  }
  var remember: Bool {
    get { defaults.object(forKey: key("remember")) as? Bool ?? true }
    set {
      defaults.set(newValue, forKey: key("remember"))
      if !newValue { defaults.removeObject(forKey: key("styles")) }
    }
  }
  var format: CaptureColor.Format {
    get { .init(rawValue: defaults.integer(forKey: key("format"))) ?? .hex }
    set { defaults.set(newValue.rawValue, forKey: key("format")) }
  }
  /// Only explicit defaults are stored. Testing a microphone, selecting a device
  /// or starting a single recording can never enable the mic for a future session.
  var recording: MovieOptions {
    get {
      var value = MovieOptions.defaults()
      if let codec = defaults.string(forKey: key("codec")).flatMap(MovieOptions.Codec.init(rawValue:)) { value.codec = codec }
      if defaults.integer(forKey: key("fps")) == 60 { value.fps = 60 }
      if let delay = defaults.object(forKey: key("delay")) as? Int, [0, 3, 5].contains(delay) { value.delay = delay }
      value.system = MovieOptions.supportsSystem && (defaults.object(forKey: key("system")) as? Bool ?? true)
      return value
    }
    set {
      defaults.set(newValue.codec.rawValue, forKey: key("codec"))
      defaults.set(newValue.fps, forKey: key("fps"))
      defaults.set(newValue.delay, forKey: key("delay"))
      defaults.set(newValue.system, forKey: key("system"))
    }
  }
  var styles: [CaptureTool: CaptureStyle] {
    get {
      guard remember, let data = defaults.data(forKey: key("styles")),
            let value = try? JSONDecoder().decode([CaptureTool: CaptureStyle].self, from: data) else { return [:] }
      return value
    }
    set {
      if remember, let data = try? JSONEncoder().encode(newValue) { defaults.set(data, forKey: key("styles")) }
    }
  }
}
