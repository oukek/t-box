import SwiftUI

@available(macOS 12, *)
@MainActor
final class LauncherResults: ObservableObject {
  @Published private(set) var items: [LauncherItem] = []
  @Published private(set) var selected: String?
  @Published var message = ""
  @Published var hint = ""
  @Published var inApplication = false
  @Published var composing = false
  @Published var plugin: PluginSession?
  @Published var application: ApplicationPanel?
  var open: ((String) -> Void)?
  private let icons: NSCache<NSString, NSImage> = {
    let cache = NSCache<NSString, NSImage>()
    cache.countLimit = 100
    return cache
  }()

  func replace(_ next: [LauncherItem], preserve: Bool) {
    items = next
    if !preserve || !next.contains(where: { $0.id == selected }) { selected = next.first?.id }
  }

  func move(_ step: Int) {
    guard !items.isEmpty else { return }
    let i = items.firstIndex(where: { $0.id == selected }) ?? 0
    selected = items[(i + step + items.count) % items.count].id
  }

  func icon(for item: LauncherItem) -> NSImage? {
    if let cached = icons.object(forKey: item.id as NSString) { return cached }
    let image: NSImage?
    switch item.target {
    case .application(let url, _): image = NSWorkspace.shared.icon(forFile: url.path)
    case .plugin: image = NSImage(systemSymbolName: "puzzlepiece.extension.fill", accessibilityDescription: nil)
    case .workspace, .draft, .content, .copy:
      image = item.icon.flatMap { Data(base64Encoded: $0) }.flatMap { NSImage(data: $0) }
    }
    if let image {
      icons.setObject(image, forKey: item.id as NSString)
    }
    return image
  }

  func invalidateIcons() { icons.removeAllObjects() }

  func clear() {
    replace([], preserve: false)
    message = ""
    hint = ""
    inApplication = false
    composing = false
    invalidateIcons()
  }
}

// The search field and panel lifecycle stay outside this replaceable content area.
@available(macOS 12, *)
struct LauncherResultsView: View {
  @ObservedObject var results: LauncherResults
  var body: some View {
    VStack(spacing: 0) {
      Divider()
      if let application = results.application {
        ApplicationPanelView(session: application)
      } else if let plugin = results.plugin {
        PluginView(session: plugin)
      } else if !results.message.isEmpty || results.items.isEmpty {
        Text(results.message.isEmpty ? "没有匹配的应用或操作" : results.message)
          .foregroundColor(.secondary).frame(maxWidth: .infinity, maxHeight: .infinity)
      } else {
        ScrollViewReader { scroll in
          ScrollView {
            LazyVStack(spacing: 2) {
              ForEach(results.items) { item in
                LauncherRow(item: item, selected: item.id == results.selected, image: results.icon(for: item)) {
                  results.open?(item.id)
                }.id(item.id)
              }
            }.padding(8)
          }.onChange(of: results.selected) { id in
            if let id { scroll.scrollTo(id) }
          }
        }
      }
      Divider()
      HStack(spacing: 13) {
        Label("方舟", systemImage: "ferry.fill").font(.system(size: 12, weight: .semibold))
        if results.application == nil { Spacer() }
        if !results.hint.isEmpty && results.plugin == nil && results.application == nil {
          Text(results.hint).lineLimit(1)
        }
        if results.composing {
          LauncherKey("↩", "确认输入")
          LauncherKey("esc", "取消组词")
        } else if let application = results.application {
          ApplicationPanelKeys(session: application)
        } else if results.plugin != nil {
          LauncherKey("esc", "返回搜索")
        } else {
          LauncherKey("↑ ↓", "选择")
          if !results.inApplication {
            LauncherKey("tab", results.items.first(where: { $0.id == results.selected })?.input == nil ? "补全" : "输入内容")
          }
          LauncherKey("↩", results.selected?.hasPrefix("copy:") == true ? "复制" : "打开")
          LauncherKey("esc", results.inApplication ? "返回搜索" : "收起")
        }
      }.font(.system(size: 11.5)).foregroundColor(.secondary).padding(.horizontal, 18).frame(height: 36)
        .background(Color.primary.opacity(0.025))
    }.background(LinearGradient(colors: [LauncherStyle.accent.opacity(0.06), .clear],
                                 startPoint: .topLeading, endPoint: .bottomTrailing))
  }
}

@available(macOS 12, *)
private struct LauncherRow: View {
  let item: LauncherItem
  let selected: Bool
  let image: NSImage?
  let open: () -> Void
  @State private var hovered = false
  var body: some View {
    Button(action: open) {
      HStack(spacing: 12) {
        if let image {
          Image(nsImage: image).resizable().scaledToFit().frame(width: 30, height: 30)
        } else {
          Image(systemName: "square.grid.2x2.fill").frame(width: 30).foregroundColor(.accentColor)
        }
        Text(item.title).font(.system(size: 15, weight: selected ? .semibold : .medium))
          .lineLimit(1).layoutPriority(1)
        Spacer()
        Text(item.subtitle).font(.system(size: 12)).foregroundColor(.secondary).lineLimit(1)
        if selected { Image(systemName: "return").foregroundColor(LauncherStyle.accent) }
      }.padding(.horizontal, 12).frame(height: 46).contentShape(Rectangle())
        .background(selected ? LauncherStyle.accent.opacity(0.16) : Color.primary.opacity(hovered ? 0.06 : 0))
        .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous)
          .stroke(selected ? LauncherStyle.accent.opacity(0.24) : .clear))
    }.buttonStyle(.plain).onHover { hovered = $0 }
  }
}
