import SwiftUI

@available(macOS 12, *)
struct MacReminderEntry: View {
  @ObservedObject var model: MacTrashWatch
  let select: () -> Void
  let settings: () -> Void
  var body: some View {
    VStack(spacing: 6) {
      Divider()
      if !model.pending.isEmpty {
        Button("检查 \(model.pending.count) 个应用残留", action: select)
          .buttonStyle(LauncherButtonStyle(primary: true))
      }
      Button(action: settings) {
        HStack(spacing: 8) {
          Image(systemName: model.issue.isEmpty ? "bell" : "exclamationmark.triangle")
          Text(model.preparing ? "准备清理提醒…" : "清理提醒")
          Spacer()
          Image(systemName: "chevron.right").font(.caption)
        }.frame(height: 33).contentShape(Rectangle()).padding(.horizontal, 10)
      }.buttonStyle(.plain).foregroundColor(.secondary).font(.callout)
    }.padding(.horizontal, 12).padding(.bottom, 8)
  }
}

@available(macOS 12, *)
struct MacTrashSettings: View {
  @ObservedObject var model: MacTrashWatch
  let dismiss: () -> Void
  @State private var limit = MacTrashLimit.off
  @State private var residual = false
  var body: some View {
    VStack(alignment: .leading, spacing: 15) {
      Text("清理提醒").font(.headline)
      Text("废纸篓容量").fontWeight(.medium)
      HStack(spacing: 5) {
        ForEach(MacTrashLimit.allCases) { item in
          MacPill(name: item.title, selected: item == limit) { limit = item }
        }
      }
      Text("仅检查新放入本机废纸篓的项目。设置容量后，新项目放入时会检查总占用。不会自动清空废纸篓。")
        .foregroundColor(.secondary).fixedSize(horizontal: false, vertical: true)
      Divider()
      HStack {
        MacChoice(label: "提醒检查应用残留", on: residual) { residual.toggle() }
        Text("将应用移到废纸篓后，提醒检查关联文件")
      }
      Text("仅在方舟运行且当前账号已登录时检查。")
        .foregroundColor(.secondary).fixedSize(horizontal: false, vertical: true)
      if let until = model.snoozedUntil, until > Date() {
        Text("已暂停至 \(until, style: .time)，保存设置后恢复提醒。").foregroundColor(.secondary)
      }
      if !model.issue.isEmpty {
        MacCard {
          Text(verbatim: model.issue).fixedSize(horizontal: false, vertical: true)
          HStack {
            Button("重新检查") { model.recheck() }
            if model.needsAccess {
              Button("查看磁盘访问") { MacSettings.open(.disk) { [weak model = model] in model?.recheck() } }
            }
          }
        }
      }
      HStack {
        Button("打开废纸篓") { _ = NSWorkspace.shared.open(URL(fileURLWithPath: NSHomeDirectory() + "/.Trash")) }
        Spacer()
        Button("取消", action: dismiss).keyboardShortcut(.cancelAction)
        Button("保存") {
          model.save(limit, residual: residual)
          if model.issue.isEmpty { dismiss() }
        }.buttonStyle(LauncherButtonStyle(primary: true))
      }
    }.padding(21).frame(width: 455).buttonStyle(LauncherButtonStyle())
      .onAppear { limit = model.limit; residual = model.residual }
  }
}

/// A brief, non-key notice. It never fronts the workspace or interrupts typing.
@available(macOS 12, *)
@MainActor
final class MacReminderPanel {
  private var current: NSPanel?
  private var expiry: Task<Void, Never>?

  func close() {
    expiry?.cancel()
    expiry = nil
    current?.orderOut(nil)
    current?.contentView = nil
    current = nil
  }

  func present(symbol: String, heading: String, detail: String, action: String, perform: @escaping () -> Void,
               dismiss: String, ignore: @escaping () -> Void) {
    close()
    guard let screen = NSScreen.main else { return }
    let bounds = screen.visibleFrame.insetBy(dx: 16, dy: 16)
    let width = min(340, bounds.width)
    let panel = NSPanel(contentRect: .init(x: bounds.maxX - width, y: bounds.maxY - 115, width: width, height: 115),
      styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    panel.isOpaque = false
    panel.isReleasedWhenClosed = false
    panel.hidesOnDeactivate = false
    panel.backgroundColor = .clear
    panel.hasShadow = true
    panel.level = .floating
    panel.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary, .transient, .ignoresCycle]
    panel.contentView = NSHostingView(rootView: VStack(alignment: .leading, spacing: 7) {
      Label(heading, systemImage: symbol).font(.system(size: 13, weight: .semibold)).lineLimit(1)
      Text(verbatim: detail).font(.callout).lineLimit(1).truncationMode(.middle).foregroundColor(.secondary)
      HStack(spacing: 6) {
        Spacer()
        Button(dismiss) { [weak self] in self?.close(); ignore() }
        Button(action) { [weak self] in self?.close(); perform() }.buttonStyle(LauncherButtonStyle(primary: true))
      }.buttonStyle(LauncherButtonStyle())
    }.padding(14).frame(width: width, height: 115)
      .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16)))
    current = panel
    panel.orderFrontRegardless()
    expiry = Task { [weak self] in
      try? await Task.sleep(nanoseconds: 9_000_000_000)
      if !Task.isCancelled { self?.close() }
    }
  }
}

