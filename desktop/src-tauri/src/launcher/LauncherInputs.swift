import Foundation

struct LauncherInput: Decodable, Equatable {
  let name: String
  let search: Bool
  let prefix: String?
  var panel: Bool?
  var pattern: String?
  var panelId: String?
}

struct LauncherRequest: Equatable {
  let id: String
  let term: String
  let search: Bool
  let symbolic: Bool
  var panelId: String?

  enum Match: Equatable {
    case unique(LauncherRequest)
    case ambiguous([String])
  }

  /// Sorting and pinning must never decide which application receives text.
  static func resolve(_ text: String, in items: [LauncherItem]) -> Match? {
    let clean = text.drop(while: \.isWhitespace)
    guard !clean.isEmpty else { return nil }
    var best = 0
    var matches = [Self]()
    for item in items {
      guard let input = item.input, let appID = item.applicationID else { continue }
      let rank: Int
      let prefixLength: Int
      let symbolic: Bool
      let search: Bool
      if let prefix = input.prefix, !prefix.isEmpty, clean.hasPrefix(prefix) {
        rank = 4
        symbolic = true
        prefixLength = prefix.count
        search = false
      } else {
        func starts(with keyword: String) -> Bool {
          !keyword.isEmpty && clean.dropFirst(keyword.count).first?.isWhitespace == true &&
            String(clean.prefix(keyword.count)).caseInsensitiveCompare(keyword) == .orderedSame
        }
        symbolic = false
        if starts(with: appID) {
          rank = 3
          prefixLength = appID.count
          search = input.search
        } else if starts(with: input.name) {
          rank = 2
          prefixLength = input.name.count
          search = input.search
        } else if starts(with: item.title) {
          rank = 1
          prefixLength = item.title.count
          search = false
        } else if input.panel == true, let pattern = input.pattern, !pattern.isEmpty,
                  clean.utf16.count <= 2100, String(clean).trimmingCharacters(in: .whitespacesAndNewlines)
                    .range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil {
          // Only bundled, trusted application modules may publish an implicit match.
          rank = 0
          prefixLength = 0
          search = false
        } else { continue }
      }
      guard rank >= best else { continue }
      if rank > best { matches.removeAll(); best = rank }
      let term = String(clean.dropFirst(prefixLength)).trimmingCharacters(in: .whitespacesAndNewlines)
      matches.append(Self(id: item.id, term: term, search: search, symbolic: symbolic, panelId: input.panelId))
    }
    guard let first = matches.first else { return nil }
    if matches.count == 1 { return .unique(first) }
    return .ambiguous(matches.compactMap { $0.id.split(separator: ":").dropFirst().first.map(String.init) }.sorted())
  }
}

/// Only explicit application prefixes reach the shell. Preview is local, while
/// the optional scoped search is delayed and cancellable independently.
@available(macOS 12, *)
@MainActor
final class LauncherInputs {
  typealias Call = (String, String, String, @escaping (Any?) -> Void) -> Void
  var call: Call?
  var render: (([LauncherItem], String) -> Void)?
  var submitted: (() -> Void)?
  private var generation = 0
  private var pending: Task<Void, Never>?
  private(set) var request: LauncherRequest?
  private var draft: [LauncherItem] = []
  private var matches: [LauncherItem] = []
  private var status = ""
  private var awaitingCopy = false
  private var waitingForReturn = false

  func cancel() {
    generation &+= 1
    pending?.cancel()
    pending = nil
    if request?.search == true { call?("cancel", "", "") { _ in } }
    request = nil
    draft = []
    matches = []
    status = ""
    waitingForReturn = false
    awaitingCopy = false
  }

  func waitForPreview() -> Bool {
    if awaitingCopy { waitingForReturn = true }
    return awaitingCopy
  }

  func present(_ next: LauncherRequest, source: LauncherItem) {
    if request == next { return }
    cancel()
    request = next
    let ticket = generation
    let term = next.term
    guard term.utf16.count <= 1024 else {
      render?([], "输入过长，最多 1024 个字符")
      return
    }
    func action(_ detail: String) -> LauncherItem {
      LauncherItem(id: next.id, title: source.title, subtitle: detail, target: .draft(next.id, term), icon: source.icon)
    }
    let search = next.search && !term.isEmpty && term.utf16.count <= 100
    status = search ? "正在搜索…" : next.search && term.utf16.count > 100 ? "内容搜索限 100 字" : ""
    awaitingCopy = next.symbolic && !term.isEmpty && call != nil
    draft = awaitingCopy ? [] : [action(term.isEmpty ? "继续输入或回车打开" : term)]
    render?(draft, awaitingCopy ? "正在计算…" : status)
    guard !term.isEmpty else { return }
    call?("preview", next.id, term) { [weak self] value in
      guard let self, self.generation == ticket else { return }
      let response = value as? [String: Any]
      let detail = response?["detail"] as? String ?? term
      self.draft = [action(detail)]
      if let copy = response?["copy"] as? String, !copy.isEmpty, copy.utf8.count <= 2048 {
        self.draft.insert(LauncherItem(id: "copy:" + next.id, title: copy, subtitle: "复制结果",
          target: .copy(copy), icon: source.icon), at: 0)
      }
      self.awaitingCopy = false
      self.render?(self.matches + self.draft, self.status)
      if self.waitingForReturn {
        self.waitingForReturn = false
        self.submitted?()
      }
    }
    guard search else { return }
    pending = Task { [weak self] in
      try? await Task.sleep(nanoseconds: 240_000_000)
      guard !Task.isCancelled, let self, self.generation == ticket else { return }
      self.call?("search", next.id, term) { [weak self] value in
        guard let self, self.generation == ticket else { return }
        let result = value as? [String: Any]
        let hits = result?["hits"] as? [[String: String]]
        self.matches = (hits ?? []).prefix(20).compactMap { hit in
          guard let handle = hit["handle"], UUID(uuidString: handle) != nil, let title = hit["title"] else { return nil }
          let detail = [source.input?.name, hit["detail"]].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
          return LauncherItem(id: "hit:" + handle, title: title, subtitle: detail,
                              target: .content(handle), icon: source.icon)
        }
        self.status = hits == nil || result?["partial"] as? Bool == true ? "内容搜索暂不可用" :
          self.matches.isEmpty ? "未找到匹配内容" : ""
        self.render?(self.matches + self.draft, self.status)
      }
    }
  }

  func open(_ handle: String, completion: @escaping (Bool) -> Void) {
    let ticket = generation
    call?("open", handle, "") { [weak self] result in
      guard let self, self.generation == ticket else { return }
      let success = result as? Bool == true
      if !success {
        self.matches.removeAll { $0.id == "hit:" + handle }
        self.status = "内容已失效，请重新搜索"
        self.render?(self.matches + self.draft, self.status)
      }
      completion(success)
    }
  }
}
