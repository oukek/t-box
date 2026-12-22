import SwiftUI

enum IslandColor {
  static let mint = Color(red: 0.42, green: 0.92, blue: 0.79)
  static let blue = Color(red: 0.49, green: 0.74, blue: 1.0)
  static let gold = Color(red: 1.0, green: 0.73, blue: 0.42)
  static let muted = Color.white.opacity(0.62)
  static let tile = Color.white.opacity(0.055)
  static let line = Color.white.opacity(0.10)
}

@available(macOS 12, *)
struct IslandButton: View {
  let text: String
  var icon: String?
  var color: Color?
  var compact = false
  var iconOnly = false
  let action: () -> Void
  @State private var over = false
  init(_ text: String, _ icon: String? = nil, color: Color? = nil, compact: Bool = false, iconOnly: Bool = false,
       action: @escaping () -> Void) {
    self.text = text
    self.icon = icon
    self.color = color
    self.compact = compact
    self.iconOnly = iconOnly
    self.action = action
  }
  var body: some View {
    Button(action: action) {
      HStack(spacing: 6) {
        if let icon { Image(systemName: icon).font(.system(size: compact ? 12 : 14, weight: .medium)) }
        if !iconOnly { Text(verbatim: text).lineLimit(1).minimumScaleFactor(0.78) }
      }.font(.system(size: compact ? 12 : 13, weight: .medium))
        .foregroundColor(color ?? (over ? .white : .white.opacity(0.84)))
        .padding(.horizontal, iconOnly ? 7 : compact ? 8 : 12).frame(height: compact ? 26 : 32)
        .background(RoundedRectangle(cornerRadius: compact ? 7 : 10, style: .continuous)
          .fill((color ?? .white).opacity(over ? 0.16 : color == nil ? 0.045 : 0.105)))
        .contentShape(Rectangle())
    }.buttonStyle(.plain).help(text).accessibilityLabel(text).onHover { over = $0 }
  }
}

@available(macOS 12, *)
struct IslandField: View {
  let placeholder: String
  @Binding var text: String
  var submit: () -> Void
  var body: some View {
    HStack(spacing: 7) {
      Image(systemName: "magnifyingglass").foregroundColor(IslandColor.muted)
      TextField(placeholder, text: $text).textFieldStyle(.plain).onSubmit(submit)
    }.padding(.horizontal, 10).frame(height: 32).background(IslandColor.tile)
      .overlay(RoundedRectangle(cornerRadius: 9).stroke(IslandColor.line)).cornerRadius(9)
  }
}

@available(macOS 12, *)
struct IslandEditor: View {
  let placeholder: String
  @Binding var text: String
  var limit: Int
  @FocusState private var focused: Bool
  var body: some View {
    ZStack(alignment: .topLeading) {
      if text.isEmpty {
        Text(placeholder).foregroundColor(IslandColor.muted).allowsHitTesting(false).padding(.leading, 6)
      }
      if #available(macOS 13, *) {
        TextEditor(text: bounded).scrollContentBackground(.hidden).focused($focused)
      } else {
        TextEditor(text: bounded).focused($focused)
      }
    }.font(.system(size: 14)).padding(11)
      .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(IslandColor.tile))
      .overlay(RoundedRectangle(cornerRadius: 12).stroke(focused ? IslandColor.mint.opacity(0.6) : IslandColor.line))
      .onAppear { DispatchQueue.main.async { focused = true } }
  }
  private var bounded: Binding<String> {
    Binding(get: { text }, set: { value in
      if value.utf16.count <= limit { text = value }
      else { text = String(decoding: value.utf16.prefix(limit), as: UTF16.self) }
    })
  }
}

@available(macOS 12, *)
struct IslandToolbar: View {
  let title: String
  let model: IslandModel
  var refresh: (() -> Void)?
  var body: some View {
    HStack(spacing: 8) {
      IslandButton("返回", "chevron.left", compact: true, iconOnly: true) { model.back() }
      Text(verbatim: title).font(.system(size: 14, weight: .semibold)).lineLimit(1)
      Spacer()
      if let refresh { IslandButton("刷新", "arrow.clockwise", compact: true, iconOnly: true, action: refresh) }
      IslandButton("收起", "chevron.up", compact: true, iconOnly: true) { model.move(.rest) }
    }
  }
}

@available(macOS 12, *)
struct IslandEmpty: View {
  let icon: String
  let text: String
  var detail: String?
  var body: some View {
    VStack(spacing: 8) {
      Image(systemName: icon).font(.system(size: 24, weight: .light)).foregroundColor(IslandColor.mint)
      Text(text).font(.system(size: 14, weight: .medium))
      if let detail { Text(detail).font(.system(size: 12)).foregroundColor(IslandColor.muted).multilineTextAlignment(.center) }
    }.frame(maxWidth: .infinity, maxHeight: .infinity)
  }
}

func islandClock(_ seconds: TimeInterval) -> String {
  let value = Int(max(0, min(604800, seconds.isFinite ? seconds : 0)).rounded(.up))
  return value >= 3600 ? String(format: "%d:%02d:%02d", value / 3600, value / 60 % 60, value % 60) :
    String(format: "%02d:%02d", value / 60, value % 60)
}
