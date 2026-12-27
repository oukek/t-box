import SwiftUI
import Quartz

@available(macOS 12, *)
private struct MacPreview: NSViewRepresentable {
  let item: MacItem
  func makeNSView(context: Context) -> QLPreviewView {
    let panel = QLPreviewView(frame: .zero, style: .normal)!
    panel.shouldCloseWithWindow = false
    panel.autostarts = false
    return panel
  }
  func updateNSView(_ panel: QLPreviewView, context: Context) {
    if item.unchanged { panel.previewItem = item.url as NSURL }
    else { panel.previewItem = nil }
  }
  static func dismantleNSView(_ view: QLPreviewView, coordinator: ()) { view.close() }
}

@available(macOS 12, *)
struct MacReviewSheet: View {
  @ObservedObject var model: MacReviewSession
  let sheet: MacReviewSession.Sheet
  let tool: MacTool
  @State private var areas: Set<MacCleanupArea> = []
  @State private var remember = false
  @Environment(\.dismiss) private var dismiss

  private var title: String {
    switch sheet {
    case .confirm: return "确认移入废纸篓"
    case .result(let result): return result.stopped ? "已停止处理" : result.failures.isEmpty ? "处理完成" : "部分项目未处理"
    case .details: return "需要注意"
    case .issues: return "扫描未覆盖的内容"
    case .rescan: return "重新扫描当前范围？"
    case .preview(let item): return item.name
    case .preferences: return "选择扫描范围"
    case .components: return tool == .clean ? "仅查看占用" : "关联的服务和扩展"
    case .browserGuide: return "浏览器数据管理"
    }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 15) {
      Text(verbatim: title).font(.system(size: 16, weight: .semibold)).lineLimit(1).truncationMode(.middle)
      Divider()
      content
      Divider()
      HStack {
        actions
      }.buttonStyle(LauncherButtonStyle())
    }.padding(20).frame(width: 518).frame(maxHeight: 500)
      .onAppear { areas = model.areas; remember = model.remember }
  }

  @ViewBuilder private var content: some View {
    switch sheet {
    case .confirm:
      let items = model.selected
      Text("\(items.count) 项 · \(MacUnits.size(model.selectedBytes))").font(.headline)
      Text(warning).font(.callout).foregroundColor(.secondary).lineSpacing(2).fixedSize(horizontal: false, vertical: true)
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 10) {
          ForEach(items) { item in
            VStack(alignment: .leading, spacing: 3) {
              HStack {
                Text(verbatim: item.name).lineLimit(1).truncationMode(.middle)
                Spacer()
                Text(MacUnits.size(item.bytes)).foregroundColor(.secondary)
              }
              if item.cautious {
                Text(verbatim: item.detail).foregroundColor(.orange).font(.caption)
              }
              Text(verbatim: (item.id as NSString).abbreviatingWithTildeInPath)
                .font(.caption).foregroundColor(.secondary).lineLimit(2).truncationMode(.middle).help(item.id)
            }
          }
        }
      }.frame(minHeight: 70, idealHeight: 215)
    case .preview(let item):
      MacPreview(item: item).frame(height: 320)
    case .result(let outcome):
      Text("已移入废纸篓 \(outcome.moved.count) 项，合计 \(MacUnits.size(outcome.bytes))。用时 \(String(format: "%.1f", model.elapsed)) 秒。")
        .fixedSize(horizontal: false, vertical: true)
      Text("移入废纸篓后仍占用磁盘。可在访达中放回，清空后无法直接恢复。").foregroundColor(.secondary)
        .fixedSize(horizontal: false, vertical: true)
      if !outcome.failures.isEmpty { reasons(outcome.access.details + outcome.failures) }
    case .issues(let progress):
      Text(verbatim: progress.summary).font(.headline)
      reasons(progress.reasons)
      if model.returnedFromSettings {
        Text("以上为上次扫描的结果。重新扫描后会更新，已允许的权限无需重复设置。")
          .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
      }
    case .rescan:
      Text("重新扫描会清除当前 \(model.selection.count) 项勾选，不会移动或删除文件。")
        .fixedSize(horizontal: false, vertical: true)
    case .details(let issues): reasons(issues)
    case .preferences:
      ScrollView {
        VStack(alignment: .leading, spacing: 8) {
          ForEach(MacCleanupArea.allCases) { area in
            HStack {
              MacChoice(label: area.rawValue, on: areas.contains(area)) {
                if !areas.insert(area).inserted { areas.remove(area) }
              }
              VStack(alignment: .leading, spacing: 3) {
                Text(area.rawValue).fontWeight(.medium)
                Text(area.summary).font(.caption).foregroundColor(.secondary).fixedSize(horizontal: false, vertical: true)
              }
            }
          }
        }.frame(maxWidth: .infinity, alignment: .leading)
      }.frame(height: 285)
      HStack {
        MacChoice(label: "记住本次范围", on: remember) { remember.toggle() }
        Text("在这台 Mac 上记住当前账号的扫描范围")
      }
    case .components:
      Text(tool == .clean ? "这些项目不会自动清理。请用 Xcode 管理模拟器，或在访达中检查废纸篓。" : "系统服务和驱动由 macOS 或应用自带的卸载器管理。建议先查看这些项目，再处理应用程序。")
        .foregroundColor(.secondary).fixedSize(horizontal: false, vertical: true)
      ScrollView {
        ForEach(model.report?.managed ?? []) { entry in
          HStack {
            VStack(alignment: .leading, spacing: 3) {
              Text(entry.title).fontWeight(.medium)
              Text(verbatim: entry.id).font(.caption).lineLimit(2).truncationMode(.middle).help(entry.id)
            }
            Spacer()
            Button("定位") { NSWorkspace.shared.activateFileViewerSelecting([entry.url]) }
              .buttonStyle(LauncherButtonStyle())
          }.padding(.vertical, 5)
        }
      }.frame(height: 205)
    case .browserGuide:
      ScrollView {
        VStack(alignment: .leading, spacing: 12) {
          Text("自动填充、保存的密码和混合数据库由对应浏览器管理，可避免同时移走书签、银行卡或其他账号资料。")
          ForEach(MacBrowserRules.definitions, id: \.bundle) { browser in
            if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: browser.bundle) {
              HStack {
                VStack(alignment: .leading, spacing: 4) {
                  Text(browser.name).fontWeight(.semibold)
                  Text(browser.safari ? "设置 → 隐私 / 自动填充，历史记录 → 清除历史记录" :
                    browser.firefox ? "设置 → 隐私与安全 → 历史记录 / 密码" : "设置 → 隐私与安全 / 自动填充和密码")
                    .font(.caption).foregroundColor(.secondary)
                }
                Spacer()
                Button("打开") { NSWorkspace.shared.openApplication(at: url, configuration: .init()) }
                  .buttonStyle(LauncherButtonStyle())
              }
            }
          }
        }.padding(.trailing, 4)
      }.frame(height: 300)
    }
  }

  private var warning: String {
    let text: String
    switch tool {
    case .applications: text = "请先退出应用。容器和支持文件可能包含本地数据，其他版本也可能共用这些目录。"
    case .privacy: text = "请先退出浏览器。清理可能导致网站退出登录、标签页或离线资料丢失，部分数据可能通过浏览器同步。"
    case .photos: text = "相似照片可能有不同细节。请确认每组要留下的照片。"
    case .duplicates: text = "同一文件可能在不同项目中被引用。请复核每组保留的位置。"
    default: text = "请核对下列路径。归档、设备备份和下载的文件可能无法重建。"
    }
    return text + " 此操作不会清空废纸篓。"
  }

  private func reasons(_ text: [String]) -> some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 9) {
        ForEach(text.indices, id: \.self) { i in
          Text(verbatim: text[i]).fixedSize(horizontal: false, vertical: true)
        }
      }.frame(maxWidth: .infinity, alignment: .leading)
    }.frame(minHeight: 45, idealHeight: min(225, CGFloat(text.count) * 38))
  }

  private func accessActions(_ issues: MacFileAccessIssues) -> some View {
    ForEach(issues.panes) { pane in
      Button(pane.title) { MacSettings.open(pane, onReturn: model.permissionReturn()) }
    }
  }

  @ViewBuilder private var actions: some View {
    switch sheet {
    case .confirm:
      Spacer()
      Button("取消") { dismiss() }.keyboardShortcut(.cancelAction)
      Button("移到废纸篓") { model.confirmRemoval() }
        .buttonStyle(LauncherButtonStyle(primary: true, destructive: true))
    case .preferences:
      Button("恢复默认") { areas = MacCleanupArea.defaults }
      Spacer()
      Button("取消") { dismiss() }.keyboardShortcut(.cancelAction)
      Button("保存并扫描") {
        model.setScope(areas, remember: remember)
        model.start(.cleanup(areas))
      }.buttonStyle(LauncherButtonStyle(primary: true)).disabled(areas.isEmpty)
    case .result(let outcome):
      if outcome.access.panes.isEmpty {
        Button("查看废纸篓") { _ = NSWorkspace.shared.open(URL(fileURLWithPath: NSHomeDirectory() + "/.Trash")) }
      } else {
        accessActions(outcome.access)
      }
      Spacer()
      Button("完成") { dismiss() }.keyboardShortcut(.cancelAction)
    case .issues(let progress):
      if !model.returnedFromSettings { accessActions(progress.access) }
      Spacer()
      Button("关闭") { dismiss() }.keyboardShortcut(.cancelAction)
      if model.returnedFromSettings {
        Button("重新扫描") { model.rescan() }.buttonStyle(LauncherButtonStyle(primary: true))
      }
    case .rescan:
      Spacer()
      Button("保留选择") { dismiss() }.keyboardShortcut(.cancelAction)
      Button("重新扫描") { model.rescan(discardSelection: true) }.buttonStyle(LauncherButtonStyle(primary: true))
    case .details:
      Spacer()
      Button("知道了") { dismiss() }.keyboardShortcut(.cancelAction)
    case .preview(let item):
      Button("在访达中显示") { NSWorkspace.shared.activateFileViewerSelecting([item.url]) }
      Spacer()
      Button("关闭") { dismiss() }.keyboardShortcut(.cancelAction)
    case .components:
      if tool == .applications { Button(MacSettings.Pane.login.title) { MacSettings.open(.login, reviewing: true) } }
      Spacer()
      Button("关闭") { dismiss() }.keyboardShortcut(.cancelAction)
    case .browserGuide:
      Spacer()
      Button("完成") { dismiss() }.keyboardShortcut(.cancelAction)
    }
  }
}

