import AppKit

@available(macOS 12, *)
@MainActor
extension IslandModel {
  var catalog: [IslandModule] {
    IslandModule.builtins.filter { $0.id != "today" || sessions.provider(.schedule) != nil || sessions.provider(.tasks) != nil } +
      IslandModule.widgets.filter { $0.id != "month" || sessions.provider(.schedule) != nil } +
      extensions.catalog + sessions.sources.map { IslandModule($0.key, $0.label, $0.icon) }
  }
  var shortcutCatalog: [IslandModule] {
    (IslandModule.additional + IslandModule.builtins + extensions.catalog + sessions.sources.map { IslandModule($0.key, $0.label, $0.icon) } + applicationActions).filter {
      switch $0.id {
      case "compose": return sessions.provider(.notes) != nil
      case "focus": return sessions.provider(.focus) != nil
      case "capture": return CaptureShortcut.supported
      case "today": return sessions.provider(.schedule) != nil || sessions.provider(.tasks) != nil
      case "now": return false
      default: return true
      }
    }
  }
  func module(_ key: String) -> IslandModule {
    (catalog + IslandModule.additional).first { $0.id == key } ?? IslandModule("jobs", "后台任务", "arrow.down.circle")
  }
  func resolve(_ key: String) -> String {
    if key != "now" { return key }
    if music.track?.playing == true && !columns.contains("music") { return "music" }
    if activities.live.tasks.contains(where: \.active), !columns.contains("jobs"), activities.focus == nil { return "jobs" }
    if music.track != nil && !columns.contains("music") && activities.focus == nil { return "music" }
    if let focus = sessions.provider(.focus), !columns.contains(focus.key) { return "focus" }
    return ["jobs", "monitor", "tray"].first { !columns.contains($0) } ?? "jobs"
  }
  func source(_ key: String) -> IslandProvider? {
    switch key {
    case "month": return sessions.provider(.schedule)
    case "focus": return sessions.provider(.focus)
    case "compose": return sessions.provider(.notes)
    case "today": return sessions.provider(.schedule) ?? sessions.provider(.tasks)
    default: return sessions.provider(key: key)
    }
  }
  func session(_ key: String) -> ApplicationPanel? { sessions.slots[key]?.session }

  func refreshOverview() {
    let active = page == .drop ? dragReturn ?? .rest : page
    let settings = active == .edit ? editor.draft : scenePreferences
    let available = Set(catalog.map(\.id))
    var next = settings.layout
    if settings.stacks == nil && active != .edit {
      next.stacks = settings.visibleColumns(available: available).map { [$0] }
    }
    let all = next.stacks.flatMap { $0 }
    if columns != all { columns = all }
    if layout != next { layout = next }
    if active == .home && !all.contains("native.mirror") && mirror.active != nil { mirror.stop() }
    let showing = active == .home || active == .edit
    let keys = showing ? all.map(resolve) : []
    if resolvedColumns != keys { resolvedColumns = keys }
    var pluginKeys = active == .home ? keys : []
    if case .detail(let key) = active { pluginKeys = [key] }
    extensions.retain(usable ? pluginKeys : [], model: self)
    let watching = trackActivities
    var slots: [(String, IslandProvider, String, String)] = []
    if watching {
      for role in [IslandRole.schedule, .focus] {
        if let provider = sessions.provider(role),
          role == .schedule ? columns.contains("today") || columns.contains("month") || columns.contains(provider.key) :
            columns.contains("now") || columns.contains(provider.key) || preferences.shortcuts.contains("focus") || activities.focus != nil {
          slots.append(("live." + role.rawValue, provider, "activity", ""))
        }
      }
    }
    if usable {
      if showing {
        for (column, stack) in next.stacks.enumerated() {
          for (row, raw) in stack.enumerated() {
            let key = resolve(raw)
            let name = IslandLayout.slot(column, row)
            if key == "today" {
              if let calendar = sessions.provider(.schedule) { slots.append((name + ".first", calendar, "compact", "")) }
              if let tasks = sessions.provider(.tasks) { slots.append((name + ".second", tasks, "compact", "")) }
            } else if let provider = source(key) {
              slots.append((name, provider, key == "month" ? "menu" : "compact", ""))
            }
          }
        }
      }
      if case .detail(let key) = active, let provider = source(key) {
        slots.append(("detail", provider, "detail", key == "compose" ? "compose" : detailQuery))
      }
    }
    let old = sessions.slots.mapValues(\.id)
    sessions.retain(Set(slots.map(\.0)))
    for (key, source, size, term) in slots {
      sessions.attach(key, to: source, size: size, term: term)
    }
    if sessions.slots.mapValues(\.id) != old { objectWillChange.send() }
    let detail = active == .detail("monitor")
    var gauges: Set<MacGauge> = []
    if active == .glance || keys.contains("monitor") { gauges.formUnion([.memory, .cpu, .network]) }
    if keys.contains("monitor") || keys.contains("disk") { gauges.insert(.disk) }
    if keys.contains("rates") { gauges.insert(.network) }
    if keys.contains("thermal") { gauges.formUnion([.temperature, .fan]) }
    if keys.contains("memory") { gauges.insert(.memory) }
    let sampling: MacPerformance.Demand? = gauges.isEmpty ? nil : .init(gauges: gauges)
    monitor.listen(demand, !usable || page == .drop ? nil : detail ? .panel : sampling)
    let showWeather = usable && (active == .detail("weather") || keys.contains("weather"))
    if showWeather { weather.refresh() } else if weather.busy || !weather.places.isEmpty { weather.cancel() }
    devices.listen(visible: usable && (active == .detail("devices") || keys.contains("devices")), bluetooth: preferences.bluetooth)
    changed?()
  }

  func activate(_ identifier: String) {
    guard usable else { return }
    if IslandModule.isApplicationAction(identifier) {
      guard applicationActions.contains(where: { $0.id == identifier }) else { return }
      move(.rest)
      choose?(identifier)
      return
    }
    detailQuery = ""
    let key = resolve(identifier)
    switch key {
    case "launcher", "capture", "show":
      move(.rest)
      choose?(key)
    case "settings": move(.edit)
    default: move(.detail(key))
    }
  }

  func perform(_ operation: String, id: String = "") {
    guard let call, !transaction else { return }
    let token = account
    transaction = true
    let reveal = operation == "inbox" || operation == "result" || operation.hasPrefix("message-")
    if reveal { showHost?() }
    call("islandAction", id, operation) { [weak self] value in
      guard let self, self.account == token else { return }
      self.transaction = false
      if value as? Bool != true { self.notify("操作未完成，请在方舟中核对最新状态"); return }
      if reveal { self.move(.rest) }
    }
  }

  func handle(_ alert: IslandAlert, primary: Bool) {
    activities.dismiss(clear: true)
    if alert.destination == "today" {
      guard let slot = sessions.slots["live.schedule"], let current = slot.session.activity,
        alert.id == "meeting." + current.id, current.end > Date() else {
        activate("today")
        return
      }
      if primary, let action = current.action, !slot.session.busy {
        slot.session.invoke(action)
      } else {
        detailQuery = current.id
        move(.detail("today"))
      }
    } else if primary && alert.destination == "jobs", let id = alert.action {
      perform("result", id: id)
    } else { activate(alert.destination) }
  }

  func cancelDrag() {
    guard page == .drop else { return }
    move(dragReturn == .alert ? .rest : dragReturn ?? .rest)
  }
  func drop(_ urls: [URL], at target: IslandDrop) {
    guard page == .drop, usable else { return }
    move(.detail("tray"))
    files.receive(urls, at: target)
  }
  func back() {
    if page == .drop { cancelDrag(); return }
    if page == .detail("tray") && files.preview != nil { files.preview = nil; return }
    if page == .detail("prompter") && (voice.editing || voice.selected != nil) {
      voice.stop()
      voice.editing = false
      voice.selected = nil
      return
    }
    if page == .edit || (page.pinned && page != .home) { move(usable ? .home : .rest) }
    else { activities.dismiss(clear: page == .alert); move(.rest) }
  }
}
