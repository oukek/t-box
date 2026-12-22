import AppKit
import Carbon
import Combine

struct IslandLyric: Identifiable, Equatable {
  let id: Int
  let time: TimeInterval?
  let text: String
  static func parse(_ content: String) -> [Self] {
    guard let stamp = try? NSRegularExpression(pattern: #"\[(\d{1,3}):(\d{2}(?:\.\d{1,3})?)\]"#) else { return [] }
    var lines: [Self] = []
    for raw in content.prefix(64000).split(whereSeparator: \.isNewline).prefix(1000) {
      let line = String(raw.prefix(500))
      let range = NSRange(line.startIndex..., in: line)
      let times = stamp.matches(in: line, range: range)
      if times.isEmpty {
        if !line.hasPrefix("[") { lines.append(.init(id: lines.count, time: nil, text: line)) }
        continue
      }
      let body = stamp.stringByReplacingMatches(in: line, range: range, withTemplate: "").trimmingCharacters(in: .whitespaces)
      for tag in times where !body.isEmpty && lines.count < 1000 {
        let text = line as NSString
        guard let mins = Double(text.substring(with: tag.range(at: 1))),
              let secs = Double(text.substring(with: tag.range(at: 2))), secs < 60 else { continue }
        lines.append(.init(id: lines.count, time: mins * 60 + secs, text: body))
      }
    }
    return lines.sorted { ($0.time ?? .infinity, $0.id) < ($1.time ?? .infinity, $1.id) }
  }
}

enum IslandPlayer: String, CaseIterable {
  case music, spotify
  var bundleID: String { self == .music ? "com.apple.Music" : "com.spotify.client" }
  var name: String { self == .music ? "音乐" : "Spotify" }
  enum Operation {
    case read, toggle, next, previous, seek(Double)
    var command: String {
      switch self {
      case .read: return ""
      case .toggle: return "playpause"
      case .next: return "next track"
      case .previous: return "previous track"
      case .seek(let value): return value.isFinite ? "set player position to " + String(min(86400, max(0, value))) : ""
      }
    }
  }
  struct Track {
    let id: String
    let title: String
    let artist: String
    let playing: Bool
    let duration: Double
    let position: Double
    let updated = Date()
    func elapsed(at date: Date) -> TimeInterval {
      max(0, min(duration, position + (playing ? date.timeIntervalSince(updated) : 0)))
    }
  }
  enum Reply { case offline, needsConsent, permission, failed, playback(Track, Data?, String?, String?) }

  static func blocked(_ status: OSStatus) -> Reply? {
    switch status {
    case noErr: return nil
    case OSStatus(procNotFound): return .offline
    case OSStatus(errAEEventWouldRequireUserConsent): return .needsConsent
    case OSStatus(errAEEventNotPermitted): return .permission
    default: return .failed
    }
  }

  /// Only fixed commands and a finite playback position reach AppleScript. No application,
  /// plugin, track string or locally imported text is interpolated into the command.
  func script(_ operation: Operation, metadata: Bool) -> String {
    let fields = self == .music ? "persistent ID of arkCurrentItem, name of arkCurrentItem, artist of arkCurrentItem, player position, duration of arkCurrentItem" :
      "id of arkCurrentItem, name of arkCurrentItem, artist of arkCurrentItem, player position, (duration of arkCurrentItem) / 1000"
    let artwork = self == .music ? "set coverArt to raw data of artwork 1 of arkCurrentItem" : "set coverArt to artwork url of arkCurrentItem"
    let extra = metadata ? """
      try
        \(artwork)
      end try
      try
        \(self == .music ? "set songWords to lyrics of arkCurrentItem" : "set songWords to \"\"")
      end try
      """ : ""
    return """
      with timeout of 3 seconds
        if application id "\(bundleID)" is not running then return {}
        tell application id "\(bundleID)"
          \(operation.command)
          set arkCurrentItem to current track
          set coverArt to missing value
          set songWords to ""
          \(extra)
          return {\(fields), (player state is playing), coverArt, songWords}
        end tell
      end timeout
      """
  }

  func request(_ operation: Operation, prompt: Bool, previous: String?) -> Reply {
    guard !NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).isEmpty else { return .offline }
    let target = NSAppleEventDescriptor(bundleIdentifier: bundleID)
    let allowed = AEDeterminePermissionToAutomateTarget(target.aeDesc, typeWildCard, typeWildCard, prompt)
    if let failure = Self.blocked(allowed) { return failure }
    func run(_ command: Operation, metadata: Bool) -> NSAppleEventDescriptor? {
      var error: NSDictionary?
      let result = NSAppleScript(source: script(command, metadata: metadata))?.executeAndReturnError(&error)
      return error == nil ? result : nil
    }
    guard var row = run(operation, metadata: previous == nil), row.numberOfItems == 8,
      let id = row.atIndex(1)?.stringValue, let title = row.atIndex(2)?.stringValue else { return .failed }
    if let previous, id != previous, let extra = run(.read, metadata: true), extra.atIndex(1)?.stringValue == id {
      row = extra
    }
    let duration = row.atIndex(5)?.doubleValue ?? 0
    let position = row.atIndex(4)?.doubleValue ?? 0
    guard duration.isFinite, position.isFinite else { return .failed }
    let track = Track(id: id, title: String(title.prefix(200)), artist: String((row.atIndex(3)?.stringValue ?? "").prefix(200)),
                      playing: row.atIndex(6)?.booleanValue ?? false, duration: duration, position: position)
    let data = self == .music ? row.atIndex(7)?.data : nil
    return .playback(track, (data?.count ?? 0) <= 8_000_000 ? data : nil,
                     self == .spotify ? row.atIndex(7)?.stringValue : nil, row.atIndex(8)?.stringValue)
  }
}

@available(macOS 12, *)
@MainActor
final class IslandMusic: ObservableObject {
  typealias Request = (IslandPlayer, IslandPlayer.Operation, Bool, String?) -> IslandPlayer.Reply
  @Published private(set) var source: IslandPlayer?
  @Published private(set) var track: IslandPlayer.Track?
  @Published private(set) var artwork: NSImage?
  @Published private(set) var lyrics: [IslandLyric] = []
  @Published private(set) var status = ""
  @Published private(set) var denied = false
  @Published private(set) var needsConsent = false
  @Published private(set) var pending = false
  private let queue = DispatchQueue(label: "ark.island.player", qos: .userInitiated)
  private var token = UUID()
  private var timer: Timer?
  private var cover: Task<Void, Never>?
  private var visible = false
  private var active = false
  private let request: Request
  private var imported: (track: String, lyrics: [IslandLyric])?
  var changed: (() -> Void)?

  init(request: @escaping Request = { $0.request($1, prompt: $2, previous: $3) }) {
    self.request = request
  }

  func configure(_ source: IslandPlayer?, active: Bool, visible: Bool, ask: Bool = false) {
    let changedSource = source != self.source
    let replace = changedSource || self.active != active || ask
    let schedule = replace || visible != self.visible
    if changedSource || source == nil { imported = nil }
    self.visible = visible
    self.source = source
    self.active = active
    if replace {
      token = UUID()
      pending = false
      denied = false
      needsConsent = false
      clearTrack()
      status = ""
    }
    guard schedule else { return }
    timer?.invalidate()
    timer = nil
    guard source != nil, active else { return }
    if !denied && !needsConsent { refresh(prompt: ask) }
    let timer = Timer(timeInterval: visible ? 2 : 8, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated {
        guard let self, !self.denied, !self.needsConsent else { return }
        self.refresh()
      }
    }
    timer.tolerance = visible ? 0.2 : 1
    RunLoop.main.add(timer, forMode: .common)
    self.timer = timer
  }

  func refresh(_ operation: IslandPlayer.Operation = .read, prompt: Bool = false) {
    guard active, let source, !pending else { return }
    pending = true
    let previous = track?.id
    let current = token
    let request = self.request
    queue.async { [weak self] in
      let result = request(source, operation, prompt, previous)
      DispatchQueue.main.async { [weak self] in
        guard let self, self.token == current else { return }
        self.pending = false
        self.denied = false
        self.needsConsent = false
        switch result {
        case .offline: self.clearTrack(); self.status = "请先打开" + source.name
        case .needsConsent: self.clearTrack(); self.status = "点按授权连接" + source.name; self.needsConsent = true
        case .permission: self.clearTrack(); self.status = "请允许方舟控制" + source.name; self.denied = true
        case .failed: self.clearTrack(); self.status = "请在" + source.name + "中播放一首歌"
        case .playback(let track, let data, let image, let words):
          if track.id != previous {
            self.clearTrack()
            if self.imported?.track != track.id { self.imported = nil }
            self.lyrics = self.imported?.lyrics ?? IslandLyric.parse(words ?? "")
            if let data { self.artwork = NSImage(data: data) }
            if let image { self.loadCover(image, id: track.id) }
          }
          self.track = track
          self.status = ""
        }
        self.changed?()
      }
    }
  }

  private func clearTrack() {
    cover?.cancel()
    cover = nil
    track = nil
    artwork = nil
    lyrics = []
  }
  private func loadCover(_ value: String, id: String) {
    guard let url = URL(string: value), url.scheme == "https", url.host == "i.scdn.co",
          url.port == nil, url.user == nil, url.password == nil else { return }
    cover = Task { [weak self] in
      guard let (data, response) = try? await URLSession.shared.data(from: url),
        response.url?.host == "i.scdn.co", data.count <= 4_000_000, !Task.isCancelled, self?.track?.id == id else { return }
      self?.artwork = NSImage(data: data)
    }
  }

  func loadLyrics(_ url: URL) {
    guard let track, let bytes = IslandTrayStore.regular(url), bytes <= 512_000,
          let text = try? String(contentsOf: url, encoding: .utf8) else {
      status = "请选择小于 512 KB 的 UTF-8 歌词文件"
      return
    }
    let parsed = IslandLyric.parse(text)
    guard !parsed.isEmpty else { status = "未能读取歌词"; return }
    imported = (track.id, parsed)
    lyrics = parsed
    status = ""
  }
}
