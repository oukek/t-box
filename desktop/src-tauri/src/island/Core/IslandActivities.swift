import Foundation
import Combine

struct IslandLive: Decodable, Equatable {
  struct TaskRow: Decodable, Identifiable, Equatable {
    let id: String
    let kind: String
    let title: String
    let stage: String
    let status: String
    let progress: Int?
    let retry: Bool
    var active: Bool { status == "queued" || status == "running" }
    var icon: String { kind == "download" ? "arrow.down.circle" : kind == "upload" ? "arrow.up.circle" : "gearshape.2" }
  }
  struct Notice: Decodable, Equatable { let id: String; let title: String }
  struct Message: Decodable, Equatable, Identifiable {
    let id: String
    let title: String
    let actions: [String]
  }
  let tasks: [TaskRow]
  let unread: Int
  let notice: Notice?
  let messages: [Message]?
  static let empty = Self(tasks: [], unread: 0, notice: nil, messages: nil)
  static func decode(_ data: [String: Any]) -> Self? {
    guard JSONSerialization.isValidJSONObject(data),
      let encoded = try? JSONSerialization.data(withJSONObject: data), encoded.count <= 64000,
      let state = try? JSONDecoder().decode(Self.self, from: encoded),
      state.unread >= 0, (state.messages?.count ?? 0) <= 8,
      state.messages?.allSatisfy({ $0.id.count <= 128 && $0.title.count <= 90 && $0.actions.count <= 3 &&
        $0.actions.allSatisfy { $0.count <= 32 } }) != false,
      Set(state.messages?.map(\.id) ?? []).count == (state.messages?.count ?? 0),
      state.tasks.count <= 20, Set(state.tasks.map(\.id)).count == state.tasks.count,
      state.tasks.allSatisfy({ $0.title.count <= 100 && $0.id.count <= 256 && $0.stage.count <= 80 }) else { return nil }
    return state
  }
}

struct IslandAlert: Equatable {
  let id: String
  let title: String
  let detail: String
  let icon: String
  let destination: String
  var action: String?
  var expires: Date?
}

/// One timer for a nearest event, focus deadline and snoozed reminders. A refresh cannot
/// produce another completion merely because a new panel or a second window was opened.
@available(macOS 12, *)
@MainActor
final class IslandActivities: ObservableObject {
  @Published private(set) var focus: PanelActivity?
  @Published private(set) var meeting: PanelActivity?
  @Published private(set) var live = IslandLive.empty
  @Published private(set) var pending: IslandAlert?
  @Published private(set) var banner: IslandAlert?
  private var seen: [String] = []
  private var initialized = false
  private var snoozes: [String: (Date, IslandAlert)] = [:]
  private var wakeup: Timer?
  private var namespace = ""
  private let defaults: UserDefaults
  var deliver: ((IslandAlert) -> Bool)?
  var expired: ((IslandRole) -> Void)?
  var changed: (() -> Void)?
  var enabled = true
  init(defaults: UserDefaults = .standard) { self.defaults = defaults }

  func select(_ owner: String) {
    clear()
    namespace = "ark.island.seen." + IslandPreferences.namespace(owner)
    seen = defaults.stringArray(forKey: namespace) ?? []
  }

  func clear() {
    wakeup?.invalidate()
    wakeup = nil
    snoozes.removeAll()
    focus = nil
    meeting = nil
    live = .empty
    pending = nil
    banner = nil
    initialized = false
    seen = []
    namespace = ""
  }

  func update(_ value: IslandLive) {
    guard value != live || !initialized else { return }
    let previous = live
    live = value
    defer { initialized = true; changed?() }
    if initialized {
      for task in value.tasks where task.status == "completed" &&
        previous.tasks.contains(where: { $0.id == task.id && $0.active }) {
        post(.init(id: "task." + task.id, title: task.title, detail: "任务已完成", icon: "checkmark.circle",
                   destination: "jobs", action: task.id))
      }
      if let item = value.notice, item.id != previous.notice?.id {
        post(.init(id: "notice." + item.id, title: item.title, detail: "新通知", icon: "bell", destination: "inbox", action: item.id))
      }
    }
    discard { item in
      (item.destination == "jobs" && !value.tasks.contains(where: { $0.id == item.action })) ||
        (item.destination == "inbox" && (value.unread == 0 || value.messages?.contains(where: { $0.id == item.action }) == false))
    }
  }

  private func discard(_ matches: (IslandAlert) -> Bool) {
    snoozes = snoozes.filter { !matches($0.value.1) }
    if let pending, matches(pending) { self.pending = nil }
    if let banner, matches(banner) { self.banner = nil }
  }

  func revoke(_ role: IslandRole) {
    guard role == .focus || role == .schedule else { return }
    let destination = role == .focus ? "focus" : "today"
    discard { $0.destination == destination }
    if role == .focus { focus = nil } else { meeting = nil }
    evaluate()
    changed?()
  }

  func sync(_ role: IslandRole, _ value: PanelActivity?, now: Date = Date()) {
    guard role == .schedule || role == .focus else { return }
    let old = role == .focus ? focus : meeting
    guard old != value else { return }
    if role == .focus { focus = value } else { meeting = value }
    if old?.id != value?.id {
      let destination = role == .focus ? "focus" : "today"
      discard { $0.destination == destination }
    }
    // A server refresh can report completion just before the local deadline timer fires.
    if role == .focus, value == nil, let old, !old.paused { finish(old, at: now) }
    evaluate(now)
    changed?()
  }

  private func finish(_ activity: PanelActivity, at now: Date) {
    guard activity.end <= now, now.timeIntervalSince(activity.end) < 300 else { return }
    post(.init(id: "focus." + activity.id, title: activity.title, detail: "计时结束", icon: "timer", destination: "focus"))
  }

  func evaluate(_ now: Date = Date()) {
    wakeup?.invalidate()
    wakeup = nil
    guard enabled else { return }
    discard { $0.expires.map { $0 <= now } ?? false }
    var dates: [Date] = []
    for (id, pair) in snoozes {
      if pair.0 <= now {
        snoozes.removeValue(forKey: id)
        if pair.1.expires.map({ $0 > now }) ?? true { post(pair.1, repeatReminder: true) }
      } else { dates.append(pair.0) }
    }
    if let focus, !focus.paused {
      if focus.end <= now {
        self.focus = nil
        finish(focus, at: now)
        expired?(.focus)
      } else { dates.append(focus.end) }
    }
    if let meeting {
      if meeting.end <= now {
        self.meeting = nil
        expired?(.schedule)
      } else {
        dates.append(meeting.end)
        if let when = meeting.reminder {
          if when > now { dates.append(when) }
          else if let start = meeting.start, start > now {
            post(.init(id: "meeting." + meeting.id, title: meeting.title, detail: meeting.detail,
                       icon: "calendar", destination: "today", action: meeting.action, expires: meeting.end))
          }
        }
      }
    }
    if let date = dates.min() {
      let timer = Timer(fire: date, interval: 0, repeats: false) { [weak self] _ in
        MainActor.assumeIsolated { self?.evaluate(); self?.changed?() }
      }
      timer.tolerance = 0.1
      RunLoop.main.add(timer, forMode: .common)
      wakeup = timer
    }
  }

  func post(_ alert: IslandAlert, repeatReminder: Bool = false) {
    guard enabled, !namespace.isEmpty else { return }
    if !repeatReminder {
      let fingerprint = IslandPreferences.namespace(alert.id)
      guard !seen.contains(fingerprint) else { return }
      seen = Array((seen + [fingerprint]).suffix(64))
      defaults.set(seen, forKey: namespace)
    }
    pending = alert
    if deliver?(alert) == true { banner = alert }
  }

  func dismiss(clear: Bool = false) {
    if clear { pending = nil }
    banner = nil
  }

  func snooze(_ alert: IslandAlert, now: Date = Date()) {
    let delay: TimeInterval = alert.destination == "today" ? 120 : 300
    if !seen.contains(IslandPreferences.namespace(alert.id)) {
      seen = Array((seen + [IslandPreferences.namespace(alert.id)]).suffix(64))
      defaults.set(seen, forKey: namespace)
    }
    snoozes[alert.id] = (now.addingTimeInterval(delay), alert)
    dismiss(clear: true)
    evaluate(now)
  }
}
