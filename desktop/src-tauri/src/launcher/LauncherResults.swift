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
  @Published var previewing = false
  @Published var clipboard: ClipboardHistory?
  private let readings = UUID()
  @Published var nativePreview: MacTool? {
    didSet { performance?.listen(readings, MacPerformance.Demand.forTool(nativePreview)) }
  }
  var performance: MacPerformance? {
    willSet { performance?.listen(readings, nil) }
    didSet { performance?.listen(readings, MacPerformance.Demand.forTool(nativePreview)) }
  }
  var openTool: ((MacTool) -> Void)?
  @Published var extraStart: Int?
  var open: ((String) -> Void)?
  var select: ((String) -> Void)?
  private let icons: NSCache<NSString, NSImage> = {
    let cache = NSCache<NSString, NSImage>()
    cache.countLimit = 100
    return cache
  }()

  func replace(_ next: [LauncherItem], preserve: Bool) {
    extraStart = nil
    items = next
    if !preserve || !next.contains(where: { $0.id == selected }) { selected = next.first?.id }
  }

  func highlight(_ id: String) {
    if items.contains(where: { $0.id == id }) { selected = id }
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
    case .host: image = NSApp.applicationIconImage
    case .clipboard: image = NSImage(systemSymbolName: "doc.on.clipboard", accessibilityDescription: nil)
    case .application(let url, _): image = NSWorkspace.shared.icon(forFile: url.path)
    case .plugin: image = NSImage(systemSymbolName: "puzzlepiece.extension.fill", accessibilityDescription: nil)
    case .workspace, .draft, .content, .copy:
      if item.id == "island" || item.id == "island:settings" {
        image = NSImage(systemSymbolName: item.id == "island" ? "rectangle.topthird.inset.filled" : "slider.horizontal.3", accessibilityDescription: item.title)
      } else if let tool = MacTool(command: item.id) {
        image = NSImage(systemSymbolName: tool.info.icon, accessibilityDescription: tool.info.title)
      } else if let tool = CaptureShortcut(rawValue: item.id) {
        image = NSImage(systemSymbolName: tool.info.icon, accessibilityDescription: tool.info.title)
      } else {
        image = item.icon.flatMap { Data(base64Encoded: $0) }.flatMap { NSImage(data: $0) }
      }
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
    previewing = false
    clipboard = nil
    nativePreview = nil
    invalidateIcons()
  }
}

// The search field and panel lifecycle stay outside this replaceable content area.
@available(macOS 12, *)
struct LauncherResultsView: View {
  @ObservedObject var results: LauncherResults
  @ViewBuilder private var detail: some View {
    if let native = results.nativePreview, let monitor = results.performance {
      MacToolPreview(tool: native, monitor: monitor) { results.openTool?($0) }
    } else if let application = results.application {
      ApplicationPanelView(session: application, previewing: results.previewing)
    } else if let plugin = results.plugin {
      PluginView(session: plugin, previewing: results.previewing)
    }
  }

  private var candidates: some View {
    ScrollViewReader { scroll in
      ScrollView {
        LazyVStack(spacing: 2) {
          ForEach(results.items) { item in
            if let index = results.extraStart, results.items.indices.contains(index), results.items[index].id == item.id {
              Text("其他预览").font(.caption).foregroundColor(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading).padding(.leading, 12).padding(.top, 12).padding(.bottom, 4)
            }
            LauncherRow(item: item, selected: item.id == results.selected, compact: results.previewing,
                        image: results.icon(for: item), select: { results.select?(item.id) },
                        open: { results.open?(item.id) }).id(item.id)
          }
        }.padding(8)
      }.onChange(of: results.selected) { id in
        if let id { scroll.scrollTo(id) }
      }
    }
  }

  var body: some View {
    VStack(spacing: 0) {
      Divider()
      if let history = results.clipboard {
        ClipboardView(history: history)
      } else if !results.previewing && (results.application != nil || results.plugin != nil) {
        detail
      } else if !results.message.isEmpty || results.items.isEmpty {
        Text(results.message.isEmpty ? "没有匹配的应用或操作" : results.message)
          .foregroundColor(.secondary).frame(maxWidth: .infinity, maxHeight: .infinity)
      } else {
        GeometryReader { proxy in
          HStack(spacing: 0) {
            candidates.frame(width: results.previewing ? min(290, max(185, proxy.size.width * 0.36)) : proxy.size.width)
            if results.previewing {
              Divider()
              detail.frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Color.primary.opacity(0.026))
            }
          }
        }
      }
      Divider()
      HStack(spacing: 13) {
        Label("方舟", systemImage: "ferry.fill").font(.system(size: 12, weight: .semibold))
        if results.application == nil || results.previewing { Spacer() }
        if !results.hint.isEmpty && results.plugin == nil && results.application == nil {
          Text(results.hint).lineLimit(1)
        }
        if results.composing {
          LauncherKey("↩", "确认输入")
          LauncherKey("esc", "取消组词")
        } else if let history = results.clipboard {
          ClipboardKeys(history: history)
          LauncherKey("esc", "返回")
        } else if results.previewing {
          LauncherKey("↑ ↓", "切换")
          if results.nativePreview == nil { LauncherKey("tab", "输入内容") }
          LauncherKey("↩", results.plugin == nil ? "打开" : "进入插件")
          LauncherKey("esc", "返回")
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
  let compact: Bool
  let image: NSImage?
  let select: () -> Void
  let open: () -> Void
  @State private var hovered = false
  var body: some View {
    HStack(spacing: 0) {
      Button(action: select) {
        HStack(spacing: 11) {
          if let image {
            Image(nsImage: image).resizable().scaledToFit().frame(width: 30, height: 30)
          } else {
            Image(systemName: "square.grid.2x2.fill").frame(width: 30).foregroundColor(.accentColor)
          }
          VStack(alignment: .leading, spacing: 2) {
            Text(item.title).font(.system(size: compact ? 14 : 15, weight: selected ? .semibold : .medium))
            if compact { Text(item.subtitle).font(.system(size: 11)).foregroundColor(.secondary) }
          }.lineLimit(1).layoutPriority(1)
          Spacer(minLength: 0)
          if !compact { Text(item.subtitle).font(.system(size: 12)).foregroundColor(.secondary).lineLimit(1) }
          if !selected && item.previewId != nil {
            Image(systemName: "rectangle.split.2x1").font(.caption).foregroundColor(.secondary)
          }
        }.padding(.leading, 12).padding(.trailing, selected ? 0 : 12)
          .frame(height: compact ? 51 : 46).contentShape(Rectangle())
      }
      if selected {
        Button(action: open) {
          Image(systemName: "return").foregroundColor(LauncherStyle.accent).frame(width: 36, height: 40).contentShape(Rectangle())
        }.help("打开" + item.title).accessibilityLabel("打开" + item.title)
      }
    }.buttonStyle(.plain).onHover { hovered = $0 }
      .background(selected ? LauncherStyle.accent.opacity(0.16) : Color.primary.opacity(hovered ? 0.06 : 0))
      .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous)
        .stroke(selected ? LauncherStyle.accent.opacity(0.24) : .clear))
  }
}
