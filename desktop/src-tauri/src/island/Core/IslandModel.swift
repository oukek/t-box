import AppKit
import Combine

@available(macOS 12, *)
@MainActor
final class IslandModel: ObservableObject {
  @Published private(set) var page: IslandPage = .rest
  @Published private(set) var preferences = IslandPreferences()
  @Published var columns: [String] = []
  @Published var resolvedColumns: [String] = []
  @Published var layout = IslandLayout(stacks: [[], [], []])
  var maximumHeight: CGFloat = 0
  private(set) var editor = IslandLayoutDraft()
  @Published private(set) var applicationActions: [IslandModule] = []
  @Published private(set) var notice = ""
  @Published var target: IslandDrop?
  @Published var transaction = false
  @Published var volume: IslandVolume.Reading?
  @Published var detailQuery = ""
  let extensions = IslandRegistry()
  let workspace = IslandWorkspace()
  let mirror = IslandWindowPreview()
  @Published var textDrag = false
  @Published var input = ""
  @Published var meetingStart: Date?
  let activities = IslandActivities()
  let sessions = IslandSessions()
  let files = IslandFiles()
  let music = IslandMusic()
  let weather = IslandWeather()
  let devices = IslandDevices()
  let voice = IslandPrompter()
  let camera = IslandCamera()
  let output = IslandVolume()
  let monitor: MacPerformance
  let clipboard: ClipboardHistory
  let demand = UUID()
  var call: LauncherInputs.Call? {
    didSet { sessions.call = call; files.call = call }
  }
  var startCleanup: (() -> Void)?
  var choose: ((String) -> Void)?
  var showHost: (() -> Void)?
  var changed: (() -> Void)?
  var changePage: ((IslandPage, IslandPage) -> Void)?
  var showAlert: ((IslandAlert) -> Bool)?
  var hold: ((Bool) -> Void)?
  var availabilityChanged: (() -> Void)?
  private(set) var owner = ""
  private(set) var available = false
  private var temporarilyHidden = false
  private var servicesLoaded = false
  private(set) var account = UUID()
  private var liveTimer: Timer?
  private var liveCount = 0
  private var toast: Task<Void, Never>?
  private var volumeDismissal: Task<Void, Never>?
  private var lastClipboardClose: (() -> Void)?
  private var ownsClipboardSearch = false
  private var lyricsPicker: NSOpenPanel?
  private var settingsTrip: UUID?
  var tappedAlert: IslandAlert?
  var dragReturn: IslandPage?
  var draftNote: [String: String]?
  var pinned: Bool { page.pinned || page == .drop }
  var usable: Bool { !owner.isEmpty && available && preferences.enabled }
  var trackActivities: Bool { !owner.isEmpty && preferences.enabled && preferences.activities && (available || temporarilyHidden) }

  init(monitor: MacPerformance, clipboard: ClipboardHistory) {
    self.monitor = monitor
    self.clipboard = clipboard
    IslandFeatures.install(extensions)
    sessions.onClose = { [weak self] slot, _ in
      if slot.provider.role == .notes && slot.submittedFields { self?.draftNote = nil }
      if self?.page == .rest { self?.refreshOverview() } else { self?.move(.rest) }
    }
    sessions.onRender = { [weak self] key, slot, afterAction in
      guard let self, key == "detail", slot.provider.role == .notes else { return }
      let session = slot.session
      if session.fields["note"] == "", let draft = self.draftNote?["note"] {
        session.fields["note"] = draft
      } else if afterAction && slot.submittedFields && session.fields["note"] == nil {
        self.draftNote = nil
      }
    }
    sessions.onActivity = { [weak self] source, item, action in
      guard let self else { return }
      if action || source.role == .focus || self.detailQuery.isEmpty {
        self.activities.sync(source.role, item)
      }
    }
    sessions.changed = { [weak self] in self?.changed?() }
    activities.deliver = { [weak self] item in self?.showAlert?(item) == true }
    activities.expired = { [weak self] role in
      DispatchQueue.main.async { [weak self] in self?.refresh(role) }
    }
    activities.changed = { [weak self] in
      guard let self else { return }
      if let alert = self.tappedAlert, alert != self.activities.banner {
        self.tappedAlert = nil
        if self.page == .alert { self.move(.rest) }
        else if self.dragReturn == .alert { self.dragReturn = .rest }
      }
      self.refreshOverview()
    }
    files.presentHost = { [weak self] in self?.move(.rest); self?.choose?("show") }
    files.message = { [weak self] text in self?.notify(text) }
    files.sharingChanged = { [weak self] active in self?.hold?(active) }
    music.changed = { [weak self] in self?.refreshOverview() }
    output.onChange = { [weak self] value in self?.showVolume(value) }
  }

  func select(_ next: String) {
    guard next != owner else { return }
    reset()
    owner = next
    preferences = .read(next)
    workspace.select(next)
    activities.select(next)
    refreshOverview()
  }

  func reset() {
    extensions.stop()
    workspace.select("")
    input = ""
    meetingStart = nil
    mirror.stop()
    account = UUID()
    cancelLyricsPicker()
    settingsTrip = nil
    setAvailable(false)
    owner = ""
    servicesLoaded = false
    if page != .rest { move(.rest) }
    sessions.clear()
    sessions.configure([])
    activities.clear()
    music.configure(nil, active: false, visible: false)
    voice.select(nil)
    camera.stop()
    devices.listen(visible: false, bluetooth: false)
    weather.select(nil)
    files.reset()
    output.listen(false)
    stopClipboard()
    toast?.cancel()
    volumeDismissal?.cancel()
    volume = nil
    draftNote = nil
    detailQuery = ""
    dragReturn = nil
    tappedAlert = nil
    target = nil
    notice = ""
    transaction = false
    preferences = .init()
    columns = []
    resolvedColumns = []
    layout = IslandLayout(stacks: [[], [], []])
    editor = IslandLayoutDraft()
    applicationActions = []
    monitor.listen(demand, nil)
  }

  func setAvailable(_ allowed: Bool, keepingActivities: Bool = false) {
    guard allowed != available || temporarilyHidden != keepingActivities else { return }
    available = allowed
    temporarilyHidden = keepingActivities
    if !allowed {
      cancelLyricsPicker()
      if !keepingActivities { settingsTrip = nil }
      if page != .rest { move(.rest) }
      volume = nil
      dragReturn = nil
      activities.dismiss(clear: !keepingActivities)
      files.cancelSharing()
      camera.stop()
      voice.stop()
      target = nil
    }
    reconcile()
  }

  func configure(_ sources: [IslandProvider]) {
    let previous = sessions.sources
    guard previous != sources else { return }
    sessions.configure(sources)
    for old in previous where !sources.contains(old) {
      if old.role == .schedule || old.role == .focus { activities.revoke(old.role) }
      if old.role == .notes { draftNote = nil }
      if page == .detail(old.key) || (page == .detail("compose") && old.role == .notes) ||
          (page == .detail("focus") && old.role == .focus) || (page == .detail("today") && old.role == .schedule) {
        move(.home)
      }
    }
    objectWillChange.send()
    if page == .edit || dragReturn == .edit { filterEditorShortcuts() }
    reconcile()
  }

  func syncActions(_ rows: [QuickRow]) {
    var seen = Set<String>()
    let next = rows.compactMap { row -> IslandModule? in
      guard IslandModule.isApplicationAction(row.id), !row.title.isEmpty, seen.insert(row.id).inserted else { return nil }
      return .init(row.id, String(row.title.prefix(36)), "bolt")
    }
    if applicationActions != next {
      applicationActions = next
      if page == .edit || dragReturn == .edit { filterEditorShortcuts() }
    }
  }

  private func filterEditorShortcuts() {
    // Stale actions must not silently consume one of the six available positions.
    let available = Set(shortcutCatalog.map(\.id))
    editor.draft.shortcuts.removeAll { !available.contains($0) }
  }

  func save(_ value: IslandPreferences) {
    guard !owner.isEmpty else { return }
    var next = value
    next.normalize()
    preferences = next
    next.store(owner)
    availabilityChanged?()
    if page == .edit { move(next.enabled && available ? .home : .rest) }
    reconcile()
  }

  func changePlayer(_ player: IslandPlayer?) {
    var next = preferences
    next.media = player?.rawValue ?? "off"
    music.configure(player, active: usable, visible: true, ask: player != nil)
    save(next)
  }

  func chooseLyrics(_ picker: NSOpenPanel) {
    guard usable, page == .detail("music"), lyricsPicker == nil, let playing = music.track?.id else { return }
    let token = account
    lyricsPicker = picker
    hold?(true)
    picker.begin { [weak self, weak picker] result in
      guard let self, let picker, self.lyricsPicker === picker else { return }
      self.lyricsPicker = nil
      self.hold?(false)
      guard self.account == token, self.page == .detail("music"), self.music.track?.id == playing,
        result == .OK, let url = picker.url else { return }
      self.music.loadLyrics(url)
    }
  }

  private func cancelLyricsPicker() {
    guard let picker = lyricsPicker else { return }
    lyricsPicker = nil
    picker.cancel(nil)
    hold?(false)
  }

  func reviewPermission(_ pane: MacSettings.Pane) {
    let destination = page
    let token = account
    let trip = UUID()
    move(.rest)
    settingsTrip = trip
    let opened = MacSettings.open(pane, from: nil) { [weak self] in
      guard let self, self.account == token, self.settingsTrip == trip, self.usable, self.page == .rest else { return }
      self.move(destination)
      if pane == .automation { self.music.refresh() }
    }
    if !opened, settingsTrip == trip {
      move(destination)
      notify("请在系统设置的隐私与安全性中检查权限")
    }
  }

  func toggleBluetooth(_ value: Bool) {
    var next = preferences
    next.bluetooth = value
    if value { devices.listen(visible: true, bluetooth: true, request: true) }
    save(next)
  }

  func move(_ next: IslandPage) {
    guard next != page, next == .rest || usable || (next == .edit && available && !owner.isEmpty) else { return }
    let before = page
    settingsTrip = nil
    if next != .drop {
      let old = before == .drop ? dragReturn ?? before : before
      if old != next { rememberNote() }
      if next == .edit && old != .edit {
        editor = IslandLayoutDraft(preferences)
        filterEditorShortcuts()
      }
      if old == .detail("music") && next != old { cancelLyricsPicker() }
      if old == .detail("clipboard") && next != old { stopClipboard() }
      if old == .detail("tray") && next != old { files.cancelTransfer(); files.clearSelection() }
      if old == .detail("camera") && next != old { camera.stop() }
      if old == .detail("prompter") && next != old { voice.stop() }
      if old == .alert && next != .alert { activities.dismiss() }
      if !next.isDetail { detailQuery = "" }
      if next != .detail("native.text") && next != .detail("native.translate") { input = "" }
      if next != .alert { tappedAlert = nil }
      dragReturn = nil
      target = nil
    } else {
      dragReturn = before
      camera.stop()
      voice.stop()
    }
    toast?.cancel()
    notice = ""
    if next != .glance && next != .rest { volume = nil }
    if next != .detail("native.mirror") && next != .home && (mirror.active != nil || before == .detail("native.mirror")) { mirror.stop() }
    page = next
    if next == .detail("clipboard") && before != .drop {
      ownsClipboardSearch = true
      lastClipboardClose = clipboard.close
      clipboard.close = { [weak self] in self?.move(.rest) }
      clipboard.search("")
    }
    if next == .detail("tray") { files.refresh() }
    reconcile()
    changePage?(before, next)
  }

  private func rememberNote() {
    guard let slot = sessions.slots["detail"], slot.provider.role == .notes,
      let text = slot.session.fields["note"] else { return }
    draftNote = text.isEmpty ? nil : ["note": text]
  }

  private func stopClipboard() {
    guard ownsClipboardSearch else { return }
    ownsClipboardSearch = false
    clipboard.close = lastClipboardClose
    lastClipboardClose = nil
    clipboard.endSearch()
  }

  func notify(_ text: String) {
    toast?.cancel()
    notice = text
    toast = Task { [weak self] in
      try? await Task.sleep(nanoseconds: 3_500_000_000)
      if !Task.isCancelled { self?.notice = "" }
    }
  }

  private func showVolume(_ value: IslandVolume.Reading) {
    guard usable, page == .rest || page == .glance else { return }
    volumeDismissal?.cancel()
    volume = value
    changed?()
    volumeDismissal = Task { [weak self] in
      try? await Task.sleep(nanoseconds: 1_500_000_000)
      if !Task.isCancelled { self?.volume = nil; self?.changed?() }
    }
  }

  func refresh(_ role: IslandRole? = nil) {
    for slot in sessions.slots.values where role == nil || slot.provider.role == role { sessions.refresh(slot) }
  }

  func reconcile() {
    if usable, !servicesLoaded {
      servicesLoaded = true
      weather.select(owner)
      files.select(owner)
      voice.select(owner)
    }
    let background = trackActivities
    activities.enabled = background
    if background && liveTimer == nil {
      activities.evaluate()
      liveCount = 0
      let timer = Timer(timeInterval: 60, repeats: true) { [weak self] _ in MainActor.assumeIsolated { self?.tick() } }
      timer.tolerance = 4
      RunLoop.main.add(timer, forMode: .common)
      liveTimer = timer
    } else if !background {
      liveTimer?.invalidate()
      liveTimer = nil
      activities.evaluate()
      activities.dismiss(clear: true)
    }
    output.listen(usable && preferences.showVolume)
    music.configure(IslandPlayer(rawValue: preferences.media), active: usable && (background || page.pinned), visible: page.pinned || page == .glance)
    refreshOverview()
  }
  private func tick() {
    workspace.prune()
    liveCount += 1
    if page == .home || liveCount % 5 == 0 { refresh(.schedule) }
    if liveCount % 5 == 0 || activities.focus != nil { refresh(.focus) }
    if page == .home, columns.contains("weather") { weather.refresh() }
  }
}
