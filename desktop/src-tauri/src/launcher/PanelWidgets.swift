import SwiftUI

@available(macOS 12, *)
struct PanelButtonLabel: View {
  let node: PanelNode
  var body: some View {
    if let icon = node.icon {
      Image(systemName: icon == .left ? "chevron.left" : "chevron.right")
        .font(.system(size: 12, weight: .semibold)).frame(width: 11)
        .accessibilityLabel(Text(verbatim: node.text ?? "")).help(node.text ?? "")
    } else { Text(verbatim: node.text ?? "") }
  }
}

/// Uniform, bounded cells keep keyboard actions and click targets in the same order.
@available(macOS 12, *)
struct PanelGrid: View {
  let nodes: [PanelNode]
  let columns: Int
  let selected: String?
  let invoke: (String) -> Void
  var body: some View {
    // Eager rows keep reused cells in sync when only their style changes (e.g. selecting another day).
    VStack(spacing: 4) {
      ForEach(0..<((nodes.count + columns - 1) / columns), id: \.self) { row in
        HStack(spacing: 5) {
          ForEach(0..<columns, id: \.self) { column in
            cell(row * columns + column).frame(maxWidth: .infinity)
          }
        }
      }
    }
  }

  @ViewBuilder private func cell(_ index: Int) -> some View {
    if !nodes.indices.contains(index) {
      Color.clear.frame(height: 1).accessibilityHidden(true)
    } else if let id = nodes[index].action, nodes[index].kind == .button {
      PanelGridButton(node: nodes[index], selected: selected == id) { invoke(id) }.id(id)
    } else {
      let node = nodes[index]
      Text(verbatim: node.text ?? "").lineLimit(1).minimumScaleFactor(0.65)
        .font(.system(size: node.style == "caption" ? 12 : 14, weight: .medium))
        .foregroundColor(node.style == "accent" ? LauncherStyle.accent : node.style == "caption" ? .secondary : .primary)
        .frame(maxWidth: .infinity, minHeight: node.text == "" && nodes.contains(where: { $0.detail != nil }) ? 35 : 25)
        .accessibilityHidden(node.text == "")
    }
  }
}

@available(macOS 12, *)
private struct PanelGridButton: View {
  let node: PanelNode
  let selected: Bool
  let invoke: () -> Void
  @Environment(\.colorScheme) private var scheme
  @State private var hovered = false
  var body: some View {
    let primary = node.style == "primary"
    let accented = node.style == "accent"
    let quiet = node.style == "quiet"
    let shape = RoundedRectangle(cornerRadius: 9, style: .continuous)
    Button(action: invoke) {
      VStack(spacing: 0) {
        PanelButtonLabel(node: node)
          .font(.system(size: node.style == "key" ? 17 : 15, weight: accented || primary ? .semibold : .medium, design: .rounded))
          .monospacedDigit().lineLimit(1).minimumScaleFactor(0.55)
        if let detail = node.detail {
          Text(verbatim: detail).font(.system(size: 10, weight: .medium))
            .lineLimit(1).minimumScaleFactor(0.72).opacity(0.86)
        }
      }
        .foregroundColor(primary ? (scheme == .dark ? .black : .white) : accented ? LauncherStyle.accent : .primary)
        .frame(maxWidth: .infinity, minHeight: node.style == "key" || node.detail != nil ? 35 : 31)
        .overlay(alignment: .topTrailing) {
          if node.marked == true {
            Circle().fill(primary ? (scheme == .dark ? Color.black : .white) : LauncherStyle.accent)
              .frame(width: 4.5, height: 4.5).padding(5).accessibilityLabel("有标记")
          }
        }
        .background(shape.fill(primary ? LauncherStyle.accent : (accented || hovered ? LauncherStyle.accent : Color.primary)
          .opacity(hovered ? 0.2 : accented ? 0.13 : quiet ? 0 : 0.065)))
        .overlay(shape.stroke(LauncherStyle.accent.opacity(selected ? 1 : hovered ? 0.5 : 0), lineWidth: 1.5))
        .contentShape(Rectangle())
    }.buttonStyle(.plain).onHover { hovered = $0 }
  }
}

/// Clocks use the local system clock. No repeated plugin execution, SDK requests or background timers.
@available(macOS 12, *)
struct PanelClock: View {
  let node: PanelNode
  private let time: DateFormatter
  private let date: DateFormatter
  private let calendar: Calendar

  init(node: PanelNode) {
    self.node = node
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: node.zone ?? "") ?? .current
    self.calendar = calendar
    func formatter(_ format: String) -> DateFormatter {
      let formatter = DateFormatter()
      formatter.locale = Locale(identifier: "zh_CN")
      formatter.calendar = calendar
      formatter.timeZone = calendar.timeZone
      formatter.dateFormat = format
      return formatter
    }
    time = formatter(node.style == "title" ? "HH:mm:ss" : "HH:mm")
    date = formatter("M 月 d 日  EEEE")
  }

  var body: some View {
    let large = node.style == "title"
    TimelineView(.periodic(from: Date(timeIntervalSince1970: 0), by: large ? 1 : 60)) { context in
      HStack(spacing: 14) {
        if large {
          dial(calendar.dateComponents([.hour, .minute, .second], from: context.date))
            .frame(width: 80, height: 80).accessibilityHidden(true)
        }
        VStack(alignment: .leading, spacing: large ? 5 : 3) {
          Text(verbatim: node.text ?? "").font(.system(size: large ? 14 : 15, weight: .medium)).lineLimit(1)
          if large {
            Text(verbatim: time.string(from: context.date))
              .font(.system(size: 37, weight: .semibold, design: .rounded)).monospacedDigit()
              .foregroundColor(LauncherStyle.accent).lineLimit(1).minimumScaleFactor(0.65)
          }
          Text(verbatim: date.string(from: context.date)).foregroundColor(.secondary).font(.callout).lineLimit(1)
        }
        Spacer(minLength: 0)
        if !large {
          Text(verbatim: time.string(from: context.date))
            .font(.system(size: 22, weight: .medium, design: .rounded)).monospacedDigit()
        }
      }
      .padding(.vertical, large ? 15 : 10).padding(.horizontal, large ? 17 : 10)
      .background(LauncherStyle.accent.opacity(large ? 0.09 : 0))
      .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
  }

  private func dial(_ parts: DateComponents) -> some View {
    let minute = Double(parts.minute ?? 0)
    let hour = Double((parts.hour ?? 0) % 12) + minute / 60
    return ZStack {
      Circle().stroke(LauncherStyle.accent.opacity(0.22), lineWidth: 1)
      ForEach(0..<12) { mark in
        Capsule().fill(Color.secondary.opacity(0.7)).frame(width: 1.5, height: mark % 3 == 0 ? 6 : 3)
          .offset(y: -34).rotationEffect(.degrees(Double(mark * 30)))
      }
      Capsule().fill(Color.primary).frame(width: 3, height: 21).offset(y: -10).rotationEffect(.degrees(hour * 30))
      Capsule().fill(Color.primary).frame(width: 2, height: 29).offset(y: -14).rotationEffect(.degrees(minute * 6))
      Capsule().fill(LauncherStyle.accent).frame(width: 1.5, height: 36).offset(y: -13)
        .rotationEffect(.degrees(Double(parts.second ?? 0) * 6))
      Circle().fill(LauncherStyle.accent).frame(width: 6, height: 6)
    }
  }
}
