import Foundation

@MainActor
private final class MockPrivacyFeed: MacPrivacyFeed {
  var deliver: ((MacDeviceSignal) -> Void)?
  var fail: (() -> Void)?
  func listen(_ enabled: Set<MacPrivacyKind>, event: @escaping (MacDeviceSignal) -> Void,
              unavailable: @escaping () -> Void) {
    deliver = event
    fail = unavailable
  }
  func stop() { deliver = nil; fail = nil }
}

extension MacToolChecks {
  @MainActor static func protection() async throws {
    let suite = "ark.test.macwatch." + UUID().uuidString
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let prefs = MacPreferences(owner: "test", defaults: defaults)
    let feed = MockPrivacyFeed()
    let model = MacProtection(stream: feed, status: { _ in
      MacDeviceSample(active: [.init(kind: .camera)], unavailable: [.microphone])
    })
    var alerts = [MacPrivacyEvent]()
    model.alert = { alerts.append($0) }
    model.configure(prefs)
    precondition(!model.listening && model.enabled.isEmpty && feed.deliver == nil)
    model.save([.camera, .microphone, .automation])
    try await until("Device state was not delivered") { model.events.count == 1 }
    precondition(model.missing == [.microphone] && alerts.first?.name == "系统未提供来源")
    let event = MacDeviceSignal(kind: .automation, bundle: "org.example.App", phase: .requested)
    let stale = feed.deliver
    stale?(event)
    stale?(event)
    precondition(model.events.count == 2 && alerts.count == 2)
    let last = model.events[0]
    model.silence(last)
    let rule = "automation:org.example.App"
    precondition(model.muted == [rule])
    let muted = model.receive(event, now: Date().addingTimeInterval(10))
    precondition(muted?.decision == "已静音" && alerts.count == 2)
    feed.fail?()
    precondition(model.missing == [.microphone, .automation])
    model.configure(MacPreferences(owner: "other", defaults: defaults))
    precondition(model.events.isEmpty && model.muted.isEmpty && !model.listening)
    model.configure(prefs)
    stale?(event)
    precondition(model.muted == [rule] && model.events.isEmpty)
    model.restore(rule)
    precondition(model.muted.isEmpty)
    for i in 1...120 {
      _ = model.receive(event, now: Date().addingTimeInterval(Double(i * 4)))
    }
    precondition(model.events.count == 100)
    model.save([])
    precondition(feed.deliver == nil && !model.listening)
    model.clear()
    precondition(model.events.isEmpty)
    model.configure(nil)
    print("Privacy · opt-in only, missing devices, use alerts, deduplication, silencing, 100-event limit and stale callbacks passed")
  }
}

