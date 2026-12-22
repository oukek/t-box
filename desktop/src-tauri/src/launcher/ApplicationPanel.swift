import SwiftUI

private struct ApplicationPanelResponse: Decodable {
  let ticket: String
  let name: String
  let panel: ApplicationPanelContent
  let activity: PanelActivity?
}

/// Optional, trusted metadata from the shell, outside the untrusted node tree.
struct PanelActivity: Decodable, Equatable {
  let id: String
  let title: String
  let detail: String
  let startsAt: Double?
  let endsAt: Double
  let remindAt: Double?
  let action: String?
  let remainingMs: Double?

  var end: Date { Date(timeIntervalSince1970: endsAt / 1000) }
  var start: Date? { startsAt.map { Date(timeIntervalSince1970: $0 / 1000) } }
  var reminder: Date? { remindAt.map { Date(timeIntervalSince1970: $0 / 1000) } }
  var paused: Bool { endsAt == 0 && remainingMs != nil }
}

struct ApplicationPanelContent: Decodable {
  struct Action: Decodable {
    enum Kind: String, Decodable { case copy, fill, callback, open, close }
    let id: String
    let title: String
    let type: Kind
    let value: String?
  }
  let view: PanelNode
  let actions: [Action]?
  let primary: String?
  let alternate: String?

  func initialFields() -> [String: String]? {
    let list = actions ?? []
    let ids = Set(list.map(\.id))
    var remaining = 100
    var fields = [String: String]()
    guard view.kind != .html, list.count <= 64, list.count == ids.count,
      list.allSatisfy({ !$0.id.isEmpty && $0.id.count <= 64 && !$0.title.isEmpty && $0.title.count <= 48 }),
      primary.map(ids.contains) ?? true, alternate.map(ids.contains) ?? true,
      view.validate(remaining: &remaining, fields: &fields, actions: ids) else { return nil }
    return fields
  }
}

// Each surface has its own tickets. A late reply can neither replace newer results
// nor run an action after the user switched account, provider or input.
@available(macOS 12, *)
@MainActor
final class ApplicationPanel: ObservableObject {
  @Published private(set) var content: ApplicationPanelContent?
  private(set) var activity: PanelActivity?
  var didReceive: ((PanelActivity?, Bool) -> Void)?
  var openExternal: ((URL) -> Bool)?
  @Published private(set) var selected: String?
  @Published private(set) var busy = false
  @Published private(set) var error = ""
  @Published var fields = [String: String]()
  private(set) var request: LauncherRequest?
  private(set) var name = ""
  private var ticket = ""
  private var generation = 0
  private var waiting: Bool?
  private var filling = false
  private var edits = [() -> Void]()
  private var height: CGFloat = 110
  private var pending: Task<Void, Never>?
  private var loading = false
  var reading: Bool { loading }
  var call: LauncherInputs.Call?
  var resize: (() -> Void)?
  var fill: ((String) -> Void)?
  var close: ((Bool) -> Void)?
  var copy: (String) -> Bool = { text in
    NSPasteboard.general.clearContents()
    return NSPasteboard.general.setString(text, forType: .string)
  }

  var preferredHeight: CGFloat { max(202, 134 + height + (error.isEmpty ? 0 : 30)) }
  var primaryTitle: String? { content?.actions?.first { $0.id == selected }?.title }
  var alternateTitle: String? { content?.actions?.first { $0.id == content?.alternate }?.title }
  func measure(_ value: CGFloat) {
    guard request != nil, value.isFinite, value > 0, abs(height - ceil(value)) > 1 else { return }
    height = ceil(value)
    resize?()
  }
  // The shell needs one bridge round trip to authorize a fill. Preserve edits
  // arriving in that gap and replay them only against the approved same-app input.
  func queueEdit(submit: Bool = false, _ edit: @escaping () -> Void) -> Bool {
    guard filling || waiting != nil, edits.count < 32 else { return false }
    if submit && edits.isEmpty { return true }
    edits.append(edit)
    return true
  }

  private func applyEdits(after update: () -> Void = {}) {
    let batch = edits
    edits.removeAll()
    let previous = request
    update()
    guard let previous, request?.id == previous.id, request?.panelId == previous.panelId else { return }
    for edit in batch { edit() }
  }

  func cancel() {
    guard request != nil else { return }
    generation &+= 1
    pending?.cancel()
    pending = nil
    request = nil
    filling = false
    edits.removeAll()
    ticket = ""
    content = nil
    activity = nil
    fields = [:]
    error = ""
    busy = false
    selected = nil
    loading = false
    waiting = nil
    height = 110
    call?("panelCancel", "", "") { _ in }
  }

  func present(_ next: LauncherRequest, name: String, implicit: Bool, force: Bool = false) {
    if request == next && (!force || filling || waiting != nil) { return }
    if request?.id != next.id || request?.panelId != next.panelId { cancel() }
    generation &+= 1
    let current = generation
    pending?.cancel()
    self.name = name
    request = next
    filling = false
    edits.removeAll()
    waiting = nil
    busy = true
    loading = true
    error = ""
    ticket = ""
    guard next.term.utf16.count <= 2000, call != nil else {
      fail("无法预览，请检查输入长度或重新打开搜索")
      return
    }
    let load: () -> Void = { [weak self] in
      self?.call?("panel", next.panelId ?? next.id, next.term) { [weak self] value in
        guard let self, self.generation == current else { return }
        self.receive(value)
      }
    }
    if implicit {
      load()
    } else {
      // Skip transient selections while navigating or editing a keyword.
      pending = Task { [weak self] in
        try? await Task.sleep(nanoseconds: 100_000_000)
        guard !Task.isCancelled, self?.generation == current else { return }
        load()
      }
    }
  }

  func saveFailed() {
    error = "已回填，未能在本机保存记录"
    resize?()
  }

  private func fail(_ message: String) {
    waiting = nil
    filling = false
    edits.removeAll()
    if loading {
      content = nil
      fields = [:]
      selected = nil
      height = 62
    }
    loading = false
    error = message
    busy = false
    resize?()
  }

  private func receive(_ value: Any?, afterAction: Bool = false) {
    guard let value = value as? [String: Any], JSONSerialization.isValidJSONObject(value),
      let data = try? JSONSerialization.data(withJSONObject: value), data.count <= 256 * 1024,
      let response = try? JSONDecoder().decode(ApplicationPanelResponse.self, from: data),
      !response.ticket.isEmpty, let fields = response.panel.initialFields() else {
      fail("面板暂时不可用，请重新输入")
      return
    }
    ticket = response.ticket
    name = response.name
    activity = response.activity
    self.fields = fields
    content = response.panel
    selected = response.panel.primary
    loading = false
    busy = false
    didReceive?(activity, afterAction)
    if let alternate = waiting {
      waiting = nil
      submit(alternate: alternate)
      if !filling && !busy { applyEdits() }
    }
  }

  func move(_ direction: Int) {
    guard !busy, let content else { return }
    var ids = [String]()
    if let primary = content.primary { ids.append(primary) }
    for id in content.view.inlineActions where !ids.contains(id) { ids.append(id) }
    guard !ids.isEmpty else { return }
    let index = ids.firstIndex(where: { $0 == selected }) ?? (direction > 0 ? -1 : 0)
    selected = ids[(index + direction + ids.count) % ids.count]
  }

  func submit(alternate: Bool = false) {
    if loading { waiting = alternate; return }
    if let action = alternate ? content?.alternate : selected { invoke(action) }
  }

  func invoke(_ id: String) {
    guard request != nil, !busy, !ticket.isEmpty, let call,
          let action = content?.actions?.first(where: { $0.id == id }) else { return }
    busy = true
    error = ""
    let current = generation
    filling = action.type == .fill
    let copied = action.type == .copy
    if copied {
      guard let text = action.value, !text.isEmpty, text.utf16.count <= 8192, copy(text) else {
        fail("未能写入剪贴板，请重试")
        return
      }
    }
    let payload: [String: Any] = ["id": id, "fields": fields, "copied": copied]
    guard let data = try? JSONSerialization.data(withJSONObject: payload),
          let body = String(data: data, encoding: .utf8) else { fail("无法提交面板内容"); return }
    call("panelAction", ticket, body) { [weak self] value in
      guard let self, self.generation == current else { return }
      let response = value as? [String: Any]
      switch response?["type"] as? String {
      case "render":
        // A menu has no query field. Its fill action returns a fresh panel
        // instead of moving text into the launcher's editor.
        self.filling = false
        self.loading = true
        self.receive(response?["updated"], afterAction: true)
      case "fill":
        guard let text = response?["text"] as? String, text.utf16.count <= 2100 else {
          self.fail("内容过长，请缩短输入")
          return
        }
        self.filling = false
        self.applyEdits { self.fill?(text) }
      case "external":
        guard action.type == .close, let text = response?["url"] as? String,
          text.utf8.count <= 2048, let url = URL(string: text), url.scheme == "https",
          url.host != nil, url.user == nil, url.password == nil, url.port == nil,
          self.openExternal?(url) == true else { self.fail("无法打开链接，请在应用中查看"); return }
        self.close?(true)
      case "close": self.close?(response?["opened"] as? Bool == true)
      default: self.fail(copied ? "已复制，未能完成后续操作" : "操作未完成，请重试")
      }
    }
  }
}

@available(macOS 12, *)
struct ApplicationPanelView: View {
  @ObservedObject var session: ApplicationPanel
  var previewing = false
  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      if let content = session.content {
        ScrollViewReader { scroll in
          ScrollView {
            PanelLayout(node: content.view, fields: $session.fields, busy: session.busy, selected: previewing ? nil : session.selected,
              copyIDs: Set((content.actions ?? []).filter { $0.type == .copy }.map(\.id)),
              invoke: session.invoke, submit: { session.submit() })
              .frame(maxWidth: .infinity, alignment: .leading)
              .background(GeometryReader { proxy in
                Color.clear.preference(key: PanelHeight.self, value: proxy.size.height)
              })
          }.onPreferenceChange(PanelHeight.self) { session.measure($0) }
            .onChange(of: session.selected) { id in if !previewing, let id { scroll.scrollTo(id) } }
        }
      } else if session.busy {
        ProgressView().controlSize(.small).frame(maxWidth: .infinity, maxHeight: .infinity)
      }
      if !session.error.isEmpty {
        Label(session.error, systemImage: "exclamationmark.circle").foregroundColor(.orange).font(.callout)
      }
    }.padding(.horizontal, 18).padding(.vertical, 13)
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
  }
}

private struct PanelHeight: PreferenceKey {
  static let defaultValue: CGFloat = 0
  static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

@available(macOS 12, *)
struct ApplicationPanelKeys: View {
  @ObservedObject var session: ApplicationPanel
  var body: some View {
    Group {
      Text(verbatim: session.name).lineLimit(1)
      Spacer()
      if let title = session.alternateTitle { LauncherKey("⇧↵", String(title.prefix(12))) }
      if let title = session.primaryTitle { LauncherKey("↵", String(title.prefix(12))) }
      LauncherKey("esc", "返回搜索")
    }
  }
}
