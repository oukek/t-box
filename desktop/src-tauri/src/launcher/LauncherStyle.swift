import SwiftUI

@available(macOS 12, *)
enum LauncherStyle {
  static let tint = NSColor(name: nil) { appearance in
    appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
      ? NSColor(srgbRed: 0.45, green: 0.87, blue: 0.80, alpha: 1)
      : NSColor(srgbRed: 0.02, green: 0.41, blue: 0.40, alpha: 1)
  }
  static let accent = Color(nsColor: tint)
}

@available(macOS 12, *)
struct LauncherKey: View {
  let key: String
  let title: String
  init(_ key: String, _ title: String) {
    self.key = key
    self.title = title
  }

  var body: some View {
    HStack(spacing: 5) {
      Text(key).font(.system(size: 11, weight: .medium, design: .rounded))
        .frame(minWidth: 13).padding(.horizontal, 4).frame(height: 18)
        .background(Color.primary.opacity(0.055))
        .clipShape(RoundedRectangle(cornerRadius: 5, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 5, style: .continuous).stroke(Color.primary.opacity(0.08)))
      Text(title)
    }.fixedSize()
  }
}

@available(macOS 12, *)
struct LauncherButtonStyle: ButtonStyle {
  var primary = false
  var destructive = false
  @Environment(\.isEnabled) private var isEnabled

  func makeBody(configuration: Configuration) -> some View {
    let accent = destructive ? Color.red : LauncherStyle.accent
    return configuration.label
      .font(.system(size: 12.5, weight: .medium)).lineLimit(1)
      .padding(.horizontal, 10).frame(height: 29)
      .foregroundColor(primary || destructive ? accent : .primary)
      .background((primary ? accent : Color.primary).opacity(configuration.isPressed ? 0.22 : primary ? 0.15 : 0.055))
      .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous)
        .stroke((primary ? accent : Color.primary).opacity(primary ? 0.2 : 0.075)))
      .opacity(isEnabled ? 1 : 0.45)
  }
}
