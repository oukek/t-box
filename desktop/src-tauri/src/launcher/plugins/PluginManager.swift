import AppKit
import SwiftUI

@available(macOS 12, *)
@MainActor
final class PluginManager: NSObject, NSWindowDelegate, ObservableObject {
  struct Review: Identifiable {
    let package: PluginPackage
    let editing: Bool
    let scope: UUID
    let directory: URL?
    let developmentID: UUID?
    let id = UUID()
  }
  enum Panel: Identifiable {
    case approval(Review)
    case console(PluginDevelopment)
    var id: UUID {
      switch self {
      case .approval(let review): return review.id
      case .console(let development): return development.id
      }
    }
  }
  @Published var panel: Panel?
  private var window: NSWindow?
  private let library: PluginLibrary
  var test: ((String) -> Void)?
  var shortcuts: (() -> Void)?

  init(library: PluginLibrary) { self.library = library }

  func inspect(_ item: PluginPackage, editing: Bool = false, directory: URL? = nil) {
    panel = .approval(Review(package: item, editing: editing, scope: library.scope, directory: directory,
                             developmentID: directory == nil ? nil : library.development?.id))
  }

  func confirm(_ review: Review, grants: Set<PluginPermission>) throws {
    let package = review.package
    guard review.scope == library.scope else { throw LauncherPluginError.message("账号已切换，请重新操作") }
    if let directory = review.directory {
      guard library.development?.id == review.developmentID else {
        throw LauncherPluginError.message("开发会话已改变，请重新选择插件")
      }
      if review.editing {
        guard let development = library.development else { throw LauncherPluginError.message("开发已停止") }
        development.updateGrants(grants)
      } else {
        try library.startDevelopment(package, at: directory, grants: grants)
      }
    } else if review.editing {
      guard var current = library.plugin(package.id), current.package == package else {
        throw LauncherPluginError.message("插件已更改或卸载，请重新操作")
      }
      current.granted = grants
      try library.save(current)
    } else { try library.install(package, grants: grants) }
  }

  func show(permissionsFor id: String? = nil) {
    let permissions = id.flatMap { library.plugin($0) }
    defer {
      if let dev = library.development, dev.launchID == id {
        inspect(dev.plugin.package, editing: true, directory: dev.directory)
      } else if let permissions { inspect(permissions.package, editing: true) }
    }
    if let window {
      NSApp.unhide(nil)
      if window.isMiniaturized { window.deminiaturize(nil) }
      window.makeKeyAndOrderFront(nil)
      NSApp.activate(ignoringOtherApps: true)
      return
    }
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 676, height: 575),
      styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    window.title = "快速启动插件"
    window.minSize = NSSize(width: 530, height: 360)
    window.isReleasedWhenClosed = false
    window.delegate = self
    let content = NSHostingView(rootView: PluginManagerView(library: library, manager: self))
    content.frame = window.contentView!.bounds
    window.contentView?.addSubview(content)
    WindowChrome.install(on: window, content: content)
    self.window = window
    window.center()
    NSApp.unhide(nil)
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
  }

  func dismiss() {
    panel = nil
    if let sheet = window?.attachedSheet { window?.endSheet(sheet, returnCode: .cancel) }
    window?.close()
    window = nil
  }

  func windowWillClose(_ notification: Notification) {
    panel = nil
    window = nil
  }

  func pick(development: Bool = false) {
    guard let window else { return }
    let picker = NSOpenPanel()
    picker.canChooseDirectories = true
    picker.canChooseFiles = false
    picker.message = development ? "选择构建输出目录（通常为 target/plugin）。仅本次开发期间自动刷新。" : "选择包含 plugin.json 的插件文件夹"
    picker.prompt = "检查插件"
    picker.beginSheetModal(for: window) { [weak self, weak window] response in
      guard let self, let window, self.window === window, response == .OK, let directory = picker.url else { return }
      do { self.inspect(try PluginPackage.read(directory), directory: development ? directory : nil) }
      catch { self.library.notice = error.localizedDescription }
    }
  }

  func export(_ package: PluginPackage) {
    guard let window else { return }
    let picker = NSOpenPanel()
    picker.canChooseDirectories = true
    picker.canChooseFiles = false
    picker.canCreateDirectories = true
    picker.prompt = "导出到此处"
    picker.message = "将在所选位置创建独立的插件目录，不会覆盖同名目录。"
    picker.beginSheetModal(for: window) { [weak self, weak window] response in
      guard let self, let window, self.window === window, response == .OK, let url = picker.url else { return }
      let destination = url.appendingPathComponent(package.id)
      do {
        try package.export(to: destination)
        NSWorkspace.shared.activateFileViewerSelecting([destination])
      } catch { self.library.notice = "无法创建插件目录，请检查权限或换一个空目录。" }
    }
  }
}

@available(macOS 12, *)
private struct PluginManagerView: View {
  @ObservedObject var library: PluginLibrary
  @ObservedObject var manager: PluginManager
  @State private var removal: InstalledPlugin?

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      HStack {
        Button { manager.pick() } label: {
          Label("导入或更新…", systemImage: "square.and.arrow.down")
        }.buttonStyle(LauncherButtonStyle(primary: true))
        Button { manager.pick(development: true) } label: {
          Label("开发模式…", systemImage: "hammer")
        }
        Button("添加示例") { manager.inspect(.example) }
        Spacer()
        Button { manager.dismiss(); manager.shortcuts?() } label: {
          Label("全局快捷键", systemImage: "keyboard")
        }
      }
      Text("开启「选中即预览」后，选中插件就会显示面板。输入关键词和空格可继续传入内容。")
        .font(.callout).foregroundColor(.secondary)
      if library.plugins.isEmpty && library.development == nil {
        VStack(spacing: 10) {
          Image(systemName: "puzzlepiece.extension").font(.system(size: 32)).foregroundColor(LauncherStyle.accent)
            .frame(width: 72, height: 72).background(LauncherStyle.accent.opacity(0.09)).cornerRadius(20).padding(.bottom, 5)
          Text("还没有安装插件").font(.headline)
          Text("添加文字示例体验自定义结果，也可以导入本地插件。").foregroundColor(.secondary)
        }.frame(maxWidth: .infinity, maxHeight: .infinity)
      } else {
        ScrollView {
          VStack(alignment: .leading, spacing: 10) {
            if let dev = library.development {
              PluginDevelopmentCard(development: dev, manager: manager, stop: { library.stopDevelopment() })
            }
            ForEach(library.plugins) { plugin in
              let paused = library.development?.plugin.id == plugin.id
              VStack(alignment: .leading, spacing: 8) {
                HStack {
                  Image(systemName: plugin.manifest.ui == nil ? "chevron.left.forwardslash.chevron.right" : "rectangle.split.2x1")
                    .font(.system(size: 12, weight: .semibold)).foregroundColor(LauncherStyle.accent)
                    .frame(width: 26, height: 26).background(LauncherStyle.accent.opacity(0.1)).cornerRadius(7)
                  Text(verbatim: plugin.manifest.name).font(.headline).lineLimit(1)
                  Text(plugin.manifest.version).foregroundColor(.secondary)
                  Spacer()
                  Text(plugin.manifest.keyword).font(.system(.body, design: .monospaced))
                    .padding(.horizontal, 8).padding(.vertical, 4).foregroundColor(LauncherStyle.accent).background(LauncherStyle.accent.opacity(0.10)).cornerRadius(6)
                  if paused { Text("正式版已暂停").font(.caption).foregroundColor(.secondary) }
                  Toggle("启用", isOn: Binding(get: { plugin.enabled }, set: { enabled in
                    var updated = plugin
                    updated.enabled = enabled
                    do { try library.save(updated) } catch { library.notice = error.localizedDescription }
                  })).toggleStyle(.switch).controlSize(.small).tint(LauncherStyle.accent).disabled(paused)
                }
                HStack {
                  Text([plugin.manifest.runtime.name, plugin.manifest.description ?? ""].filter { !$0.isEmpty }.joined(separator: " · "))
                    .lineLimit(2).foregroundColor(.secondary)
                  Spacer()
                  Toggle("选中即预览", isOn: Binding(get: { plugin.previewOnSelect }, set: { enabled in
                    var updated = plugin
                    updated.previewOverride = enabled
                    do { try library.save(updated) } catch { library.notice = error.localizedDescription }
                  })).toggleStyle(.switch).controlSize(.small).tint(LauncherStyle.accent)
                    .disabled(paused || !plugin.enabled).fixedSize()
                    .help("只向插件发送空参数，不会传入搜索框中的其他文字。")
                }
                HStack {
                  Button { manager.test?(plugin.id) } label: { Label("试运行", systemImage: "play.fill") }
                    .buttonStyle(LauncherButtonStyle(primary: true)).disabled(!plugin.enabled || paused)
                  Button("权限与详情") { manager.inspect(plugin.package, editing: true) }.disabled(paused)
                  Button("导出源码") { manager.export(plugin.package) }
                  Button("卸载") { removal = plugin }.buttonStyle(LauncherButtonStyle(destructive: true)).disabled(paused)
                  Spacer()
                  if let report = library.diagnostics[plugin.id] {
                    Text(report).font(.caption).foregroundColor(.secondary).lineLimit(2).help(report)
                  }
                }
              }.padding(14).background(Color.primary.opacity(0.034)).cornerRadius(13)
                .overlay(RoundedRectangle(cornerRadius: 13, style: .continuous).stroke(Color.primary.opacity(0.07)))
            }
          }
        }
      }
    }.padding(20).frame(minWidth: 510, maxWidth: .infinity, minHeight: 300, maxHeight: .infinity, alignment: .topLeading)
    .buttonStyle(LauncherButtonStyle())
    .background(Color(nsColor: .windowBackgroundColor))
    .sheet(item: $manager.panel) { panel in
      switch panel {
      case .approval(let review):
        let existing = review.directory != nil ? library.development?.plugin : library.plugin(review.package.id)
        PluginApproval(package: review.package, existing: existing, editing: review.editing, directory: review.directory) {
          try manager.confirm(review, grants: $0)
        }
      case .console(let development):
        PluginDevelopmentConsole(development: development, test: { manager.test?(development.launchID) })
      }
    }
    .sheet(item: $removal) { plugin in
      VStack(alignment: .leading, spacing: 14) {
        Text("卸载「" + plugin.manifest.name + "」？").font(.headline)
        Text("将删除当前账号在这台 Mac 上安装的副本和插件偏好。原始文件夹会保留。")
          .foregroundColor(.secondary).fixedSize(horizontal: false, vertical: true)
        HStack {
          Spacer()
          Button("取消") { removal = nil }.keyboardShortcut(.cancelAction)
          Button("卸载") {
            removal = nil
            do { try library.uninstall(plugin.id) } catch { library.notice = error.localizedDescription }
          }.buttonStyle(LauncherButtonStyle(primary: true, destructive: true))
        }
      }.buttonStyle(LauncherButtonStyle()).padding(22).frame(width: 366)
    }
    .alert("快速启动插件", isPresented: Binding(get: { !library.notice.isEmpty }, set: { if !$0 { library.notice = "" } })) {
      Button("知道了") { library.notice = "" }
    } message: { Text(library.notice) }
  }
}

@available(macOS 12, *)
private struct PluginApproval: View {
  let package: PluginPackage
  let existing: InstalledPlugin?
  let editing: Bool
  let directory: URL?
  let save: (Set<PluginPermission>) throws -> Void
  @Environment(\.dismiss) private var dismiss
  @State private var grants = Set<PluginPermission>()
  @State private var issue = ""
  private var manifest: PluginManifest { package.manifest }
  private var operation: String {
    if editing { return "保存" }
    if directory != nil { return "开始开发" }
    guard let existing else { return "安装" }
    switch manifest.comparedVersion(to: existing.manifest) {
    case .orderedSame: return "同版替换"
    case .orderedDescending: return "升级"
    case .orderedAscending: return "降级"
    }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text(manifest.name).font(.title2).fontWeight(.semibold)
      Text(manifest.id + " · " + manifest.runtime.name + " · " + manifest.version).foregroundColor(.secondary)
      ScrollView {
        VStack(alignment: .leading, spacing: 10) {
          if let directory {
            Text(verbatim: directory.path).font(.system(.caption, design: .monospaced)).textSelection(.enabled)
            Text("保存改动后会自动运行新代码。授权、偏好与调试记录仅在本次开发中有效，和正式版分开。")
              .fixedSize(horizontal: false, vertical: true).foregroundColor(.secondary)
            if !editing {
              Text(existing == nil ? "同一插件的已安装版本会暂停，停止开发后恢复。" : "开始后将停止上一个开发会话，并清除其临时数据。")
                .foregroundColor(.orange)
            }
          } else if let existing, !editing {
            Text(operation + " · " + existing.manifest.version + " → " + manifest.version)
              .font(.headline).foregroundColor(.orange)
            Text("将替换并启用「" + existing.manifest.name + "」。请重新勾选权限，确认来源后再允许访问原有偏好。")
              .fixedSize(horizontal: false, vertical: true).foregroundColor(.secondary)
          }
          if let description = manifest.description { Text(description) }
          Text("触发词  " + manifest.keywords.joined(separator: "、"))
          if (directory == nil ? existing?.previewOverride : nil) ?? manifest.previewOnSelect ?? false {
            Text("选中即预览 · 选中此插件时以空参数运行，不会读取搜索词。")
              .font(.callout).foregroundColor(LauncherStyle.accent)
          }
          if let apps = manifest.frontmost, !apps.isEmpty {
            Text("前台应用  " + apps.joined(separator: "、"))
          }
          Divider()
          Text("只勾选愿意授予的权限").font(.headline)
          if manifest.grants.isEmpty { Text("此插件无需额外权限。").foregroundColor(.secondary) }
          ForEach(PluginPermission.allCases.filter { manifest.grants.contains($0) }, id: \.self) { permission in
            Toggle(permission.label, isOn: Binding(get: { grants.contains(permission) }, set: { allowed in
              if allowed { grants.insert(permission) } else { grants.remove(permission) }
            }))
            if permission == .network { Text((manifest.domains ?? []).joined(separator: "、")).font(.caption) }
          }
          Text("每次运行只提供本次插件输入和获准的数据。仅安装你信任的本地插件。").font(.callout).foregroundColor(.secondary)
        }.frame(maxWidth: .infinity, alignment: .leading)
      }
      HStack {
        Spacer()
        Button("取消") { dismiss() }.keyboardShortcut(.cancelAction)
        Button(operation) {
          do { try save(grants); dismiss() } catch { issue = error.localizedDescription }
        }.buttonStyle(LauncherButtonStyle(primary: true))
      }
    }.padding(20).frame(width: 448, height: 426).buttonStyle(LauncherButtonStyle()).tint(LauncherStyle.accent)
      .onAppear { grants = editing ? (existing?.granted ?? []) : [] }
      .alert("无法保存", isPresented: Binding(get: { !issue.isEmpty }, set: { if !$0 { issue = "" } })) {
        Button("知道了") { issue = "" }
      } message: { Text(issue) }
  }
}

extension PluginPackage {
  static let example = PluginPackage(
    manifest: PluginManifest(id: "ark.demo.words", name: "文字转换", version: "1.0.0", runtime: .javascript,
      entry: "main.js", keyword: "转换", description: "输入「转换 Hello」试试大小写和空格整理。可导出为开发模板。",
      permissions: [.clipboard], previewOnSelect: true),
    code: Data("""
    export function search(query, context) {
      const text = query || 'Hello Ark'
      const output = context.action === 'trim' ? text.trim().replace(/\\s+/g, ' ') : text.toUpperCase()
      const card = (label, value, hint) => ark.card(
        ark.text(label, 'caption'),
        ark.utf8Length(value) <= 8192 ? ark.text(value, 'title') : ark.text(hint)
      )
      return {
        view: ark.column(
          ark.split(
            card('原文', text, '原文较长，可在搜索框编辑'),
            card('处理结果', output, '结果较长，可复制完整内容')
          ),
          ark.row(ark.button('转大写', 'upper'), ark.button('整理空格', 'trim'))
        ),
        actions: [
          {id:'copy', type:'copy', title:'复制结果', value:output},
          {id:'upper', type:'callback', title:'转大写'},
          {id:'trim', type:'callback', title:'整理空格'}
        ]
      }
    }
    """.utf8), html: nil)
}
