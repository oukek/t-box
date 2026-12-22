import SwiftUI

// Apps and sandboxed plugins share a bounded display tree. Only plugins can use an isolated HTML page.
struct PanelNode: Decodable {
  enum Kind: String, Decodable { case column, row, split, card, list, grid, text, field, button, result, item, clock, html }
  enum ButtonIcon: String, Decodable { case left, right }
  let kind: Kind
  let icon: ButtonIcon?
  let text: String?
  let style: String?
  let action: String?
  let id: String?
  let value: String?
  let children: [PanelNode]?
  let columns: Int?
  let zone: String?
  let detail: String?
  let marked: Bool?
  let checked: Bool?

  var buttonIDs: Set<String> { Set(inlineActions) }

  var inlineActions: [String] {
    if [.button, .item, .result].contains(kind), let action { return [action] }
    return (children ?? []).flatMap { $0.inlineActions }
  }

  func validate(remaining: inout Int, fields: inout [String: String], actions: Set<String>) -> Bool {
    var clocks = 0
    return validate(depth: 0, remaining: &remaining, clocks: &clocks, fields: &fields, actions: actions)
  }

  private func validate(depth: Int, remaining: inout Int, clocks: inout Int,
                        fields: inout [String: String], actions: Set<String>) -> Bool {
    remaining -= 1
    guard remaining >= 0, depth < 9, (text?.utf8.count ?? 0) <= (kind == .html ? 96 * 1024 : 8192) else { return false }
    if [.field, .button, .html, .text, .result, .item, .clock].contains(kind), children?.isEmpty == false { return false }
    guard (detail == nil && marked == nil && icon == nil || kind == .button), (detail?.utf16.count ?? 0) <= 24,
          checked == nil || kind == .item else { return false }
    switch kind {
    case .field:
      guard let id, !id.isEmpty, id.count <= 64, fields[id] == nil, fields.count < 12,
            (value?.utf8.count ?? 0) <= 8192 else { return false }
      fields[id] = value ?? ""
    case .button:
      guard let action, actions.contains(action), !(text ?? "").isEmpty,
            style.map({ ["primary", "accent", "quiet", "key"].contains($0) }) ?? true else { return false }
    case .grid:
      guard let columns, (1...8).contains(columns), let children, (1...56).contains(children.count),
            children.allSatisfy({ $0.kind == .text || $0.kind == .button }) else { return false }
    case .clock:
      clocks += 1
      guard clocks <= 8, let text, text.count <= 48, let zone, zone.count <= 80,
            zone.range(of: #"^[A-Za-z][\w+./-]*$"#, options: .regularExpression) != nil,
            TimeZone(identifier: zone) != nil, style == nil || style == "body" || style == "title" else { return false }
    case .item, .result:
      guard text != nil, let value, value.utf8.count <= 8192,
        action.map({ actions.contains($0) }) ?? true else { return false }
    case .html:
      guard depth == 0 else { return false }
    case .split:
      guard children?.count == 2 else { return false }
    case .row:
      guard (children?.count ?? 0) <= 8 else { return false }
    default: break
    }
    for child in children ?? [] {
      if !child.validate(depth: depth + 1, remaining: &remaining, clocks: &clocks, fields: &fields, actions: actions) { return false }
    }
    return true
  }
}

@available(macOS 12, *)
struct PanelLayout: View {
  let node: PanelNode
  @Binding var fields: [String: String]
  let busy: Bool
  var selected: String?
  let copyIDs: Set<String>
  let invoke: (String) -> Void
  let submit: () -> Void

  // A callback and its background refresh may each take a bridge round trip.
  // Block repeated clicks without dimming every cell twice. The sessions also
  // gate keyboard and accessibility actions against the current ticket.
  var body: some View { element(node).allowsHitTesting(!busy) }

  private func element(_ node: PanelNode) -> AnyView {
    let children = node.children ?? []
    switch node.kind {
    case .grid:
      return AnyView(PanelGrid(nodes: children, columns: node.columns ?? 1, selected: selected, invoke: invoke))
    case .clock:
      return AnyView(PanelClock(node: node))
    case .text:
      return AnyView(Text(verbatim: node.text ?? "")
        .font(node.style == "title" ? .system(size: 24, weight: .semibold) : node.style == "caption" ? .callout : .body)
        .foregroundColor(node.style == "caption" ? .secondary : node.style == "accent" ? LauncherStyle.accent : .primary)
        .textSelection(.enabled).fixedSize(horizontal: false, vertical: true))
    case .field:
      let key = node.id ?? ""
      return AnyView(HStack {
        Text(verbatim: node.text ?? "").font(.callout).foregroundColor(.secondary)
        TextField(node.text ?? "", text: Binding(
          get: { fields[key] ?? "" }, set: { fields[key] = String(decoding: $0.utf16.prefix(2048), as: UTF16.self) }
        )).textFieldStyle(.plain).padding(8).background(Color.primary.opacity(0.06)).cornerRadius(7)
          .disabled(busy).onSubmit { submit() }
      })
    case .button:
      let id = node.action ?? ""
      return AnyView(Button { invoke(id) } label: {
        PanelButtonLabel(node: node)
      }.buttonStyle(LauncherButtonStyle(primary: selected == id || node.style == "primary" || node.style == "accent"))
        .id(id))
    case .result, .item:
      return AnyView(PanelValue(node: node, selected: selected != nil && selected == node.action,
        copy: copyIDs.contains(node.action ?? ""), invoke: invoke).id(node.action))
    case .split, .row:
      let row = HStack(alignment: node.kind == .row ? .center : .top, spacing: 9) {
        ForEach(children.indices, id: \.self) { i in
          element(children[i]).frame(maxWidth: node.kind == .split ? .infinity : nil, alignment: .leading)
        }
      }
      if node.kind == .row {
        if children.first?.kind == .text && children.first?.style == "title" {
          return AnyView(HStack(spacing: 7) {
            element(children[0]).lineLimit(1).minimumScaleFactor(0.6)
            Spacer(minLength: 0)
            ForEach(children.indices.dropFirst(), id: \.self) { i in element(children[i]) }
          })
        }
        return AnyView(ScrollView(.horizontal, showsIndicators: false) { row })
      }
      return AnyView(row)
    case .card, .list, .column:
      let stack = VStack(alignment: .leading, spacing: node.kind == .list ? 2 : 10) {
        ForEach(children.indices, id: \.self) { i in element(children[i]) }
      }.frame(maxWidth: .infinity, alignment: .leading)
      if node.kind == .card {
        return AnyView(stack.padding(14).background(Color.primary.opacity(0.055)).cornerRadius(12))
      }
      return AnyView(stack)
    case .html: return AnyView(EmptyView())
    }
  }
}

@available(macOS 12, *)
private struct PanelValue: View {
  let node: PanelNode
  let selected: Bool
  let copy: Bool
  let invoke: (String) -> Void
  @State private var hovered = false
  private var large: Bool { node.kind == .result }
  private var label: some View {
    HStack(spacing: 12) {
      if large {
        VStack(alignment: .leading, spacing: 5) {
          Text(verbatim: node.text ?? "").foregroundColor(.secondary).lineLimit(1).truncationMode(.middle)
          Text(verbatim: node.value ?? "").font(.system(size: 31, weight: .semibold, design: .rounded))
            .monospacedDigit().foregroundColor(LauncherStyle.accent).lineLimit(1).minimumScaleFactor(0.58)
        }
        Spacer()
      } else {
        if let checked = node.checked {
          Image(systemName: checked ? "checkmark.circle.fill" : "circle")
            .font(.system(size: 17)).foregroundColor(checked ? LauncherStyle.accent : .secondary)
            .accessibilityLabel(checked ? "已完成" : "未完成")
        }
        Text(verbatim: node.text ?? "").strikethrough(node.checked == true)
          .lineLimit(1).truncationMode(.middle).foregroundColor(node.checked == true ? .secondary : .primary)
        Spacer()
        Text(verbatim: node.value ?? "").fontWeight(.medium).monospacedDigit().lineLimit(1)
      }
      if node.action != nil && node.checked == nil {
        Image(systemName: copy ? "doc.on.doc" : "arrow.up.left")
          .font(.system(size: large ? 16 : 12)).foregroundColor(LauncherStyle.accent)
      }
    }.padding(.horizontal, large ? 15 : 9).padding(.vertical, large ? 12 : 7)
      .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
      .background(LauncherStyle.accent.opacity(selected ? 0.14 : hovered ? 0.11 : large ? 0.07 : 0))
      .clipShape(RoundedRectangle(cornerRadius: large ? 13 : 7, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: large ? 13 : 7, style: .continuous)
        .stroke(LauncherStyle.accent.opacity(selected ? 0.24 : large ? 0.1 : 0)))
  }

  var body: some View {
    if let action = node.action {
      Button { invoke(action) } label: { label }
        .buttonStyle(.plain).onHover { hovered = $0 }
        .help((node.text ?? "") + " · " + (node.value ?? ""))
    } else { label.textSelection(.enabled) }
  }
}
