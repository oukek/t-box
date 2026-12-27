import AppKit
import Combine

@available(macOS 12, *)
@MainActor
final class IslandSessions {
  final class Slot {
    let id = UUID().uuidString
    let session: ApplicationPanel
    let provider: IslandProvider
    let size: String
    let term: String
    var submittedFields = false
    var needsRefresh = false
    var pending: Task<Void, Never>?
    @MainActor init(_ provider: IslandProvider, _ size: String, _ term: String) {
      self.provider = provider
      self.size = size
      self.term = term
      session = ApplicationPanel()
    }
  }

  private(set) var slots: [String: Slot] = [:]
  private(set) var sources: [IslandProvider] = []
  var call: LauncherInputs.Call?
  var onClose: ((Slot, Bool) -> Void)?
  var onRender: ((String, Slot, Bool) -> Void)?
  var onActivity: ((IslandProvider, PanelActivity?, Bool) -> Void)?
  var changed: (() -> Void)?
  var external: (URL) -> Bool = { NSWorkspace.shared.open($0) }

  func provider(_ role: IslandRole) -> IslandProvider? { sources.first { $0.role == role } }
  func provider(key: String) -> IslandProvider? { sources.first { $0.key == key } }

  func configure(_ next: [IslandProvider]) {
    guard next != sources else { return }
    sources = next
    for (key, slot) in slots where !next.contains(slot.provider) { discard(key) }
  }

  func discard(_ key: String) {
    guard let old = slots.removeValue(forKey: key) else { return }
    old.pending?.cancel()
    old.session.cancel()
  }

  func clear() {
    for name in Array(slots.keys) { discard(name) }
  }

  func retain(_ wanted: Set<String>) {
    for key in Array(slots.keys) where !wanted.contains(key) { discard(key) }
  }

  func refresh(id: String) {
    guard let slot = slots.values.first(where: { $0.id == id }) else { return }
    // WebKit can deliver a cached month's invalidation before its initial
    // presentation. Coalesce it without interrupting the in-flight action.
    if slot.size == "menu" && slot.session.busy { slot.needsRefresh = true }
    else { refresh(slot) }
  }

  func refresh(_ slot: Slot, supersedeRead: Bool = false) {
    guard !slot.session.busy || (supersedeRead && slot.session.reading),
      slot.session.fields.isEmpty, slots.values.contains(where: { $0 === slot }),
      let request = slot.session.request else { return }
    slot.session.present(request, name: slot.provider.name, implicit: true, force: true)
  }

  @discardableResult
  func attach(_ key: String, to source: IslandProvider, size: String, term: String = "") -> ApplicationPanel? {
    guard sources.contains(source) else { return nil }
    if let old = slots[key], old.provider == source, old.size == size, old.term == term { return old.session }
    discard(key)
    guard slots.count < 32 else { return nil }
    let slot = Slot(source, size, term)
    slots[key] = slot
    let session = slot.session
    session.call = { [weak self, weak slot] method, ticket, body, reply in
      guard let self, let slot, let call = self.call,
        method == "panelCancel" || self.slots[key] === slot,
        let json = try? JSONSerialization.data(withJSONObject: ["method": method, "id": ticket, "term": body, "size": size]),
        let text = String(data: json, encoding: .utf8) else { reply(nil); return }
      if method == "panelCancel" {
        call("island", slot.id, text) { _ in }
        return
      }
      slot.submittedFields = method == "panelAction" && !slot.session.fields.isEmpty
      slot.pending?.cancel()
      slot.pending = Task { [weak slot, weak self] in
        try? await Task.sleep(nanoseconds: 12_000_000_000)
        guard !Task.isCancelled, let slot, self?.slots[key] === slot else { return }
        slot.pending = nil
        reply(nil)
      }
      let pending = slot.pending
      call("island", slot.id, text) { [weak self, weak slot] response in
        guard let self, let slot, self.slots[key] === slot, slot.pending == pending, slot.pending != nil else { return }
        slot.pending?.cancel()
        slot.pending = nil
        reply(response)
      }
    }
    session.close = { [weak self, weak slot] opened in
      guard let self, let slot, self.slots[key] === slot else { return }
      // A completed action consumes its ticket. Live slots outlast the visible panel,
      // so they too must be replaced before another meeting can be opened.
      self.discard(key)
      self.onClose?(slot, opened)
    }
    session.openExternal = { [weak self, weak slot] url in
      guard let self, let slot, self.slots[key] === slot, source.role == .schedule else { return false }
      return self.external(url)
    }
    session.didReceive = { [weak self, weak slot] activity, action in
      guard let self, let slot, self.slots[key] === slot else { return }
      if slot.needsRefresh {
        slot.needsRefresh = false
        self.refresh(slot)
      }
      self.onRender?(key, slot, action)
      if slot.size != "menu" && (source.role == .schedule || source.role == .focus) {
        self.onActivity?(source, activity, action)
      }
      if action && slot.size != "menu" {
        // The provider invalidates siblings after an explicit edit, not on every passive read.
        for sibling in self.slots.values where sibling !== slot && sibling.provider == source {
          if sibling.size == "compact" || sibling.size == "activity" {
            self.refresh(sibling, supersedeRead: true)
          }
        }
      }
      self.changed?()
    }
    session.present(.init(id: "app:" + source.appId, term: term, search: false, symbolic: false, panelId: source.id),
                    name: source.name, implicit: true)
    return session
  }
}
