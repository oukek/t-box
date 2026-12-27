import SwiftUI

struct QuickRow: Identifiable, Decodable {
  let id: String
  let title: String
  let detail: String
  let shortcut: String
  let pinned: Bool
  let icon: String?
  let iconVariant: String?
  let input: LauncherInput?
  var previewId: String?

  var artwork: String? { icon }
}

@available(macOS 12, *)
@MainActor
final class QuickMenuState: ObservableObject {
  @Published var rows: [QuickRow] = []
  @Published var options: [String: Bool] = [:]
  @Published var presentation: MenuPresentation = .empty
  @Published private(set) var standalone: String?
  private let readings = UUID()
  @Published private(set) var selected: String? {
    didSet { performance.listen(readings, selected == MacTool.monitor.id ? .panel : nil) }
  }
  var searchable: Bool { options["search"] != false && !rows.isEmpty }
  var show: Bool { options["show"] != false }
  var quit: Bool { options["quit"] != false }
  @Published var query = ""
  var choose: ((String) -> Void)?
  var startCleanup: (() -> Void)?
  let session = ApplicationPanel()
  let performance: MacPerformance
  init(performance: MacPerformance? = nil) { self.performance = performance ?? MacPerformance() }

  func openMonitorTool(_ tool: MacTool) {
    if tool == .clean, let startCleanup { startCleanup() }
    else { choose?(tool.id) }
  }
  private var visible = false
  private var roomForPanel = true
  static func canSplit(_ width: CGFloat) -> Bool { width >= 640 }

  func configure(_ value: MenuPresentation) {
    guard presentation != value else { return }
    let previous = presentation
    presentation = value
    guard visible else { return }
    if let standalone {
      select(standalone)
      return
    }
    if previous.selected != value.selected || !value.panels.contains(where: { $0.id == selected }) {
      select(value.selected)
    }
  }

  func begin(availableWidth: CGFloat? = nil, standalone: String? = nil) {
    self.standalone = standalone
    roomForPanel = standalone != nil || availableWidth.map(Self.canSplit) ?? true
    visible = true
    query = ""
    select(standalone ?? presentation.selected)
  }

  func end() {
    visible = false
    standalone = nil
    selected = nil
    session.cancel()
  }

  func select(_ id: String?, force: Bool = false) {
    guard visible, roomForPanel, let entry = presentation.panels.first(where: { $0.id == id }) else {
      selected = nil
      session.cancel()
      return
    }
    if selected != entry.id { selected = entry.id }
    if entry.id == MacTool.monitor.id {
      session.cancel()
      return
    }
    session.present(LauncherRequest(id: "app:" + entry.appId, term: "", search: false,
      symbolic: false, panelId: entry.id), name: entry.name, implicit: true, force: force)
  }

  func reload() {
    guard visible, let selected, !session.busy else { return }
    if selected == MacTool.monitor.id { performance.sample(force: true); return }
    // Manual reload discards app-local caches. Automatic refresh keeps the
    // background read that just completed in this panel's own session.
    session.cancel()
    select(selected)
  }

  func refreshForClockChange() {
    // Leave the user's search, current tab, edits and in-flight actions intact.
    guard visible, let selected, selected != MacTool.monitor.id,
      !session.busy, session.fields.isEmpty else { return }
    select(selected, force: true)
  }

  func activate(_ row: QuickRow) {
    if let entry = presentation.panels.first(where: { $0.command == row.id }),
       entry.id != selected {
      select(entry.id)
    } else { choose?(row.id) }
  }
}

extension MenuPresentation.Entry {
  var command: String { id == MacTool.monitor.id ? id : "app:" + appId }
}

@available(macOS 12, *)
@MainActor
enum QuickMenuPopover {
  static func available(in visibleFrame: NSRect) -> NSSize {
    // Reserve space for the arrow, the popover border and the Dock.
    NSSize(width: max(1, visibleFrame.width - 48), height: max(1, visibleFrame.height - 60))
  }

  static func show(_ popover: NSPopover, anchoredTo button: NSStatusBarButton, state: QuickMenuState, standalone: String? = nil, rect: NSRect? = nil) {
    let visible = button.window?.screen?.visibleFrame ?? NSScreen.main?.visibleFrame
    let room = visible.map(available(in:)) ?? NSSize(width: 810, height: 510)
    state.begin(availableWidth: room.width, standalone: standalone)
    let host = NSHostingController(rootView: QuickMenu(state: state, available: room))
    // AppKit chooses an anchor using the controller's initial size. Letting
    // SwiftUI grow the view after show() can put the header above the menu bar.
    let fit = host.view.fittingSize
    let size = NSSize(width: min(room.width, ceil(fit.width)), height: min(room.height, ceil(fit.height)))
    host.view.setFrameSize(size)
    host.preferredContentSize = size
    popover.contentViewController = host
    popover.contentSize = size
    popover.show(relativeTo: rect ?? button.bounds, of: button, preferredEdge: .minY)
    host.view.window?.makeKey()
  }
}

@available(macOS 12, *)
struct QuickMenu: View {
  @ObservedObject var state: QuickMenuState
  var available = CGSize(width: 900, height: 600)
  private var results: [QuickRow] {
    let query = state.searchable ? state.query.trimmingCharacters(in: .whitespaces) : ""
    return state.rows.filter { query.isEmpty ? $0.pinned : $0.title.localizedCaseInsensitiveContains(query) }
  }
  private var split: Bool { !state.presentation.panels.isEmpty && QuickMenuState.canSplit(available.width) }
  private var selected: MenuPresentation.Entry? {
    state.presentation.panels.first { $0.id == state.selected }
  }

  var body: some View {
    if let id = state.standalone {
      VStack(spacing: 0) {
        Group {
          if id == MacTool.monitor.id {
            MacPerformancePanel(monitor: state.performance, open: state.openMonitorTool)
          } else {
            ApplicationPanelView(session: state.session, previewing: true)
          }
        }.frame(maxHeight: .infinity)
        hostActions.padding(.horizontal, 14)
      }.frame(width: min(id == MacTool.monitor.id ? 510 : 424, available.width),
              height: min(510, available.height))
        .buttonStyle(.plain)
    } else {
      combined
    }
  }

  private var combined: some View {
    HStack(spacing: 0) {
      sidebar.frame(width: split ? min(300, 0.38 * available.width) : min(324, available.width))
      if split {
        Divider().padding(.vertical, 15)
        VStack(alignment: .leading, spacing: 0) {
          HStack(spacing: 8) {
            ScrollViewReader { proxy in
              ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 5) {
                  ForEach(state.presentation.panels) { entry in
                    Button { state.select(entry.id) } label: {
                      Text(verbatim: entry.name).font(.system(size: 13, weight: .medium)).lineLimit(1)
                        .padding(.horizontal, 10).padding(.vertical, 6)
                        .foregroundColor(entry.id == state.selected ? LauncherStyle.accent : .secondary)
                        .background(LauncherStyle.accent.opacity(entry.id == state.selected ? 0.14 : 0))
                        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                    }.id(entry.id).accessibilityLabel("切换到" + entry.name)
                  }
                }
              }.onChange(of: state.selected) { id in if let id { proxy.scrollTo(id) } }
                .onAppear { if let id = state.selected { proxy.scrollTo(id) } }
            }
            if let selected {
              Button { state.reload() } label: { Image(systemName: "arrow.clockwise") }
                .help("刷新面板")
              Button { state.choose?(selected.command) } label: { Image(systemName: "arrow.up.right.square") }
                .help("打开" + selected.name)
            }
          }.padding(.horizontal, 16).padding(.vertical, 12)
          Divider().padding(.horizontal, 16)
          if state.selected == MacTool.monitor.id {
            MacPerformancePanel(monitor: state.performance, open: state.openMonitorTool)
          } else {
            ApplicationPanelView(session: state.session, previewing: true)
          }
        }.frame(width: min(510, available.width - min(300, 0.38 * available.width) - 2))
      }
    }.frame(height: split ? min(510, available.height) : nil)
      .buttonStyle(.plain)
  }

  private var sidebar: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack(spacing: 13) {
        Text("方舟").font(.headline)
        Spacer()
        Button { state.choose?("launcher") } label: {
          Label("快速启动", systemImage: "magnifyingglass").font(.callout)
        }.help("搜索本机与方舟应用")
        Button { state.choose?("plugins") } label: {
          Image(systemName: "puzzlepiece.extension")
        }.help("快速启动插件")
        Button { state.choose?("configure") } label: { Image(systemName: "gearshape") }.help("菜单栏与快捷键")
      }
      if state.searchable {
        HStack {
          Image(systemName: "magnifyingglass").foregroundColor(.secondary)
          TextField("搜索应用或操作", text: $state.query, onCommit: {
            if let first = results.first { state.choose?(first.id) }
          }).textFieldStyle(.plain)
        }.padding(9).background(Color.primary.opacity(0.055)).cornerRadius(9)
      }
      if !results.isEmpty || (state.searchable && !state.query.isEmpty) {
        ScrollView {
          LazyVStack(spacing: 2) {
            if results.isEmpty { Text("没有匹配的入口").foregroundColor(.secondary).padding() }
            ForEach(results) { row in
              QuickMenuButton(row: row, active: split && row.id == selected?.command) {
                if split { state.activate(row) } else { state.choose?(row.id) }
              }
            }
          }
        }.frame(height: split ? nil : min(320, max(0, available.height - 178), CGFloat(max(1, results.count)) * 42))
      }
      if split { Spacer(minLength: 0) }
      hostActions
    }.padding(.horizontal, 16).padding(.top, 16)
      .padding(.bottom, state.show || state.quit ? 0 : 16)
  }

  @ViewBuilder private var hostActions: some View {
    if state.show || state.quit {
      VStack(spacing: 0) {
        Divider()
        HStack(spacing: 8) {
          if state.show {
            Button { state.choose?("show") } label: {
              Label("打开方舟", systemImage: "macwindow")
            }.buttonStyle(LauncherButtonStyle(primary: true))
              .help("显示方舟主窗口").accessibilityIdentifier("ark.menu.show")
          }
          Spacer(minLength: 0)
          if state.quit {
            Button { state.choose?("quit") } label: {
              Label("退出方舟", systemImage: "power")
            }.buttonStyle(LauncherButtonStyle())
              .help("完全退出方舟，停止菜单栏和全局快捷键").accessibilityIdentifier("ark.menu.quit")
          }
        }.padding(.vertical, 10)
      }.fixedSize(horizontal: false, vertical: true).layoutPriority(1)
    }
  }
}

@available(macOS 12, *)
private struct QuickMenuButton: View {
  let row: QuickRow
  let active: Bool
  let run: () -> Void
  @State private var hover = false
  var body: some View {
    Button(action: run) {
      HStack(spacing: 10) {
        if let icon = row.artwork, let data = Data(base64Encoded: icon), let image = NSImage(data: data) {
          Image(nsImage: image).resizable().scaledToFit().frame(width: 26, height: 26).cornerRadius(6)
        } else {
          Image(systemName: MacTool(command: row.id)?.info.icon ?? CaptureShortcut(rawValue: row.id)?.info.icon ?? (row.id.hasPrefix("app:") ? "square.grid.2x2" : "bolt.fill"))
            .frame(width: 26, height: 26).foregroundColor(LauncherStyle.accent)
        }
        Text(row.title).lineLimit(1)
        Spacer()
        Text(row.detail).font(.caption).foregroundColor(.accentColor)
        Text(row.shortcut).font(.caption).foregroundColor(.secondary)
      }.padding(.horizontal, 8).frame(height: 40).contentShape(Rectangle())
        .background(LauncherStyle.accent.opacity(active ? 0.16 : hover ? 0.10 : 0)).cornerRadius(7)
    }.onHover { hover = $0 }
  }
}
