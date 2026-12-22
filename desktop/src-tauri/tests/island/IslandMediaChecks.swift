import Carbon
import AppKit

extension IslandChecks {
  /// Exercise transitions without opening any installed player or sending Apple events.
  @MainActor static func playback(_ root: URL) async throws {
    guard case .needsConsent? = IslandPlayer.blocked(OSStatus(errAEEventWouldRequireUserConsent)),
          case .permission? = IslandPlayer.blocked(OSStatus(errAEEventNotPermitted)),
          case .offline? = IslandPlayer.blocked(OSStatus(procNotFound)),
          case nil = IslandPlayer.blocked(noErr) else { preconditionFailure("Incorrect automation permission") }
    let gate = DispatchSemaphore(value: 0)
    let music = IslandMusic { player, operation, prompt, _ in
      if player == .spotify { return prompt ? .permission : .needsConsent }
      switch operation {
      case .next: return .failed
      case .previous:
        _ = gate.wait(timeout: .now() + 3)
        return .offline
      default:
        let track = IslandPlayer.Track(id: "record", title: "往返", artist: "示例", playing: true, duration: 130, position: 39)
        return .playback(track, nil, nil, "[00:01.00]第一行")
      }
    }
    defer { music.configure(nil, active: false, visible: false) }
    music.configure(.spotify, active: true, visible: false)
    try await until("Non-prompting consent check") { !music.pending }
    precondition(!music.denied && music.needsConsent)
    music.refresh(prompt: true)
    try await until("Declined consent") { !music.pending }
    precondition(music.denied && !music.needsConsent)
    music.configure(.music, active: true, visible: true, ask: true)
    try await until("Mocked player") { music.track != nil }
    precondition(music.lyrics.first?.text == "第一行")
    let file = root.appendingPathComponent("test.lrc")
    try "[00:02]本机导入".write(to: file, atomically: true, encoding: .utf8)
    music.loadLyrics(file)
    music.configure(.music, active: false, visible: false)
    precondition(music.track == nil && music.lyrics.isEmpty)
    music.configure(.music, active: true, visible: true)
    try await until("Resume same track") { !music.pending }
    precondition(music.lyrics.first?.text == "本机导入")
    music.refresh(.next)
    try await until("No track") { !music.pending }
    precondition(!music.denied && !music.needsConsent && music.track == nil && !music.status.isEmpty)
    music.refresh(.previous)
    precondition(music.pending)
    music.configure(nil, active: false, visible: false)
    gate.signal()
    music.configure(.music, active: true, visible: true)
    try await until("Outdated reply") { !music.pending }
    precondition(music.status.isEmpty && music.lyrics.first?.text == "第一行")
    print("✓ Player first consent, refusal, late response, switching and manual lyrics (simulated Apple events)")
  }
}
