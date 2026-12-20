import SwiftUI

@available(macOS 12, *)
struct MacCard<Content: View>: View {
  let content: Content
  var spacing: CGFloat
  init(spacing: CGFloat = 10, @ViewBuilder _ content: () -> Content) {
    self.spacing = spacing
    self.content = content()
  }
  var body: some View {
    VStack(alignment: .leading, spacing: spacing) { content }
      .padding(13).frame(maxWidth: .infinity, alignment: .leading)
      .background(Color(nsColor: .controlBackgroundColor).opacity(0.63))
      .clipShape(RoundedRectangle(cornerRadius: 13, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: 13, style: .continuous).stroke(Color.primary.opacity(0.07)))
  }
}

@available(macOS 12, *)
struct MacTrack: View {
  let percent: Double?
  var color = LauncherStyle.accent
  var body: some View {
    GeometryReader { size in
      ZStack(alignment: .leading) {
        Capsule().fill(Color.primary.opacity(0.075))
        Capsule().fill(color).frame(width: size.size.width * CGFloat(min(100, max(0, percent ?? 0))) / 100)
      }
    }.frame(height: 5).accessibilityHidden(true)
  }
}

@available(macOS 12, *)
struct MacNotice: View {
  let text: String
  var body: some View {
    if !text.isEmpty {
      Text(verbatim: text).font(.system(size: 13, weight: .medium))
        .fixedSize(horizontal: false, vertical: true).multilineTextAlignment(.center)
        .padding(.horizontal, 16).padding(.vertical, 10)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.primary.opacity(0.1)))
        .shadow(color: .black.opacity(0.1), radius: 8, y: 3).padding(14).allowsHitTesting(false)
    }
  }
}

@available(macOS 12, *)
struct MacBlank: View {
  let image: String
  let title: String
  let detail: String
  var body: some View {
    VStack(spacing: 11) {
      Image(systemName: image).font(.system(size: 30, weight: .light)).foregroundColor(LauncherStyle.accent)
        .frame(width: 64, height: 64).background(LauncherStyle.accent.opacity(0.09), in: RoundedRectangle(cornerRadius: 19))
      Text(verbatim: title).font(.system(size: 17, weight: .semibold))
      Text(verbatim: detail).foregroundColor(.secondary).lineSpacing(3).multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true).frame(maxWidth: 390)
    }.padding(16).frame(maxWidth: .infinity)
  }
}

@available(macOS 12, *)
struct MacPill: View {
  let name: String
  let selected: Bool
  let change: () -> Void
  var body: some View {
    Button(action: change) {
      Text(verbatim: name).font(.system(size: 12, weight: .medium)).lineLimit(1)
        .padding(.horizontal, 10).padding(.vertical, 6)
        .foregroundColor(selected ? LauncherStyle.accent : .secondary)
        .background((selected ? LauncherStyle.accent : Color.primary).opacity(selected ? 0.13 : 0.045))
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    }.buttonStyle(.plain).accessibilityAddTraits(selected ? .isSelected : [])
  }
}

@available(macOS 12, *)
struct MacChoice: View {
  let label: String
  let on: Bool
  var toggle: () -> Void
  var body: some View {
    Button(action: toggle) {
      Image(systemName: on ? "checkmark.square.fill" : "square")
        .font(.system(size: 15, weight: .medium)).foregroundColor(on ? LauncherStyle.accent : .secondary)
        .frame(width: 24, height: 26).contentShape(Rectangle())
    }.buttonStyle(.plain).accessibilityLabel(label).accessibilityValue(on ? "已勾选" : "未勾选")
  }
}

@available(macOS 12, *)
struct MacDecision: View {
  let title: String
  let detail: String
  let confirm: String
  var danger = false
  let cancel: () -> Void
  let perform: () -> Void
  var body: some View {
    ZStack {
      Color.black.opacity(0.20).onTapGesture(perform: cancel)
      VStack(alignment: .leading, spacing: 13) {
        Text(verbatim: title).font(.system(size: 16, weight: .semibold))
        Text(verbatim: detail).lineSpacing(3).foregroundColor(.secondary).fixedSize(horizontal: false, vertical: true)
        HStack {
          Spacer()
          Button("取消", action: cancel).keyboardShortcut(.cancelAction)
          Button(confirm, action: perform).buttonStyle(LauncherButtonStyle(primary: true, destructive: danger))
        }.buttonStyle(LauncherButtonStyle())
      }.padding(19).frame(maxWidth: 365)
        .background(Color(nsColor: .windowBackgroundColor), in: RoundedRectangle(cornerRadius: 16))
        .shadow(color: .black.opacity(0.15), radius: 11, y: 6).padding(12)
    }
  }
}

@available(macOS 12, *)
struct MacFilter: View {
  let prompt: String
  @Binding var text: String
  var body: some View {
    HStack(spacing: 7) {
      Image(systemName: "magnifyingglass").foregroundColor(.secondary)
      TextField(prompt, text: $text).textFieldStyle(.plain)
      if !text.isEmpty {
        Button { text = "" } label: { Image(systemName: "xmark.circle.fill").foregroundColor(.secondary) }
          .buttonStyle(.plain).accessibilityLabel("清空筛选")
      }
    }.padding(.horizontal, 10).frame(height: 30)
      .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 8))
  }
}

