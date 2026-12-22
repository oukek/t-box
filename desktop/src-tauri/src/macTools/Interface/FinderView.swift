import SwiftUI

@available(macOS 12, *)
struct MacFinderView: View {
  @ObservedObject var model: FinderController
  let window: () -> NSWindow?
  @State private var editor: Edit?
  private struct Edit: Identifiable {
    let value: String
    var id: String { value }
  }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 14) {
        MacCard(spacing: 12) {
          HStack(spacing: 12) {
            Image(systemName: "cursorarrow.click.2").font(.system(size: 19, weight: .medium))
              .foregroundColor(LauncherStyle.accent).frame(width: 40, height: 40)
              .background(LauncherStyle.accent.opacity(0.10), in: RoundedRectangle(cornerRadius: 11))
            VStack(alignment: .leading, spacing: 4) {
              Text("方舟访达右键").font(.headline)
              HStack(spacing: 5) {
                Circle().fill(model.enabled ? Color.green : Color.secondary).frame(width: 7, height: 7)
                Text(model.enabled ? "已启用" : model.canConfigure ? "未启用" : "需要完整的 macOS 安装包")
                  .font(.callout).foregroundStyle(.secondary)
              }
            }
            Spacer()
            Button(model.openingSettings ? "正在打开…" : model.enabled ? "管理扩展" : "打开系统设置") { model.manage() }
              .buttonStyle(LauncherButtonStyle(primary: true)).disabled(!model.canConfigure || model.openingSettings)
          }
          Text(model.enabled ? "右键点按文件可压缩或剪切。右键点按文件夹或窗口空白处可新建、粘贴。" :
            "在「\(MacSettings.Pane.finder.location(major: ProcessInfo.processInfo.operatingSystemVersion.majorVersion))」中开启方舟扩展。也可以直接使用下方工具。")
            .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }
        MacCard(spacing: 12) {
          operation("干净 ZIP", "doc.zipper", "跳过 __MACOSX、.DS_Store 和 ._*，保留其他隐藏文件。") {
            Button("压缩…") { model.choose(.archive, in: window()) }
            Button("解压…") { model.choose(.extract, in: window()) }
          }
          Divider()
          operation("压缩图片", "photo", "自动优化 PNG 和 JPEG，生成更小的副本，保留原图。") {
            Button("压缩图片…") { model.choose(.image, in: window()) }
          }
          Divider()
          operation("剪切与粘贴", "scissors", "粘贴时移动，重名自动编号。跨磁盘可仅复制。") {
            Button("剪切…") { model.choose(.cut, in: window()) }
            Button("粘贴到…") { model.choose(.paste, in: window()) }
          }
        }.disabled(model.active)
        MacCard(spacing: 10) {
          HStack {
            Text("新建文件").font(.headline)
            Text("\(model.formats.count) / \(FinderFormats.limit)").foregroundStyle(.secondary).font(.caption)
            Spacer()
            Button { editor = Edit(value: "") } label: { Label("添加后缀", systemImage: "plus") }
              .buttonStyle(LauncherButtonStyle(primary: true))
              .disabled(!model.canConfigure || model.formats.count >= FinderFormats.limit)
          }
          Text("在对应目录创建空文件，选中后按回车即可重命名。后缀设置在这台 Mac 上生效。")
            .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
          ForEach(model.formats, id: \.self) { suffix in
            Divider()
            HStack(spacing: 10) {
              Image(systemName: "doc.text").foregroundColor(.secondary).frame(width: 22)
              Text(verbatim: "." + suffix).font(.system(size: 13, weight: .medium, design: .monospaced))
                .lineLimit(1).truncationMode(.middle)
              Spacer()
              Button("新建…") { model.choose(.create, in: window(), suffix: suffix) }.disabled(model.active)
              Button("编辑") { editor = Edit(value: suffix) }.disabled(!model.canConfigure)
            }
          }
        }
      }.padding(18)
    }.buttonStyle(LauncherButtonStyle())
      .onAppear { model.refresh() }
      .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in model.refresh() }
      .sheet(item: $editor) { MacSuffixSheet(model: model, original: $0.value) }
  }

  private func operation<Actions: View>(_ name: String, _ symbol: String, _ detail: String,
                                         @ViewBuilder actions: () -> Actions) -> some View {
    HStack(spacing: 9) {
      Image(systemName: symbol).foregroundColor(LauncherStyle.accent).font(.system(size: 17)).frame(width: 26)
      VStack(alignment: .leading, spacing: 4) {
        Text(verbatim: name).fontWeight(.medium)
        Text(verbatim: detail).font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
      }
      Spacer(minLength: 4)
      actions()
    }
  }
}

@available(macOS 12, *)
private struct MacSuffixSheet: View {
  @ObservedObject var model: FinderController
  let original: String
  @State private var value = ""
  @State private var issue = ""
  @Environment(\.dismiss) private var dismiss
  @FocusState private var focused: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      Text(original.isEmpty ? "添加后缀" : "编辑后缀").font(.headline)
      HStack(spacing: 7) {
        Text("未命名.").foregroundStyle(.secondary)
        TextField("例如 txt、md、d.ts", text: $value).textFieldStyle(.plain)
          .focused($focused).onSubmit { update() }
      }.padding(.horizontal, 11).frame(height: 36)
        .background(Color.primary.opacity(0.035), in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).stroke(focused ? LauncherStyle.accent : Color.primary.opacity(0.14)))
      Text("可使用文字、数字、点号、下划线、加号和短横线。").font(.callout).foregroundStyle(.secondary)
      HStack {
        if !original.isEmpty {
          Button("移除后缀") { update(removing: true) }.buttonStyle(LauncherButtonStyle(destructive: true))
            .disabled(model.formats.count <= 1)
        }
        Spacer()
        Button("取消") { dismiss() }.keyboardShortcut(.cancelAction)
        Button("保存") { update() }.buttonStyle(LauncherButtonStyle(primary: true))
      }
    }.padding(20).frame(width: 400).buttonStyle(LauncherButtonStyle())
      .onAppear { value = original; focused = true }
      .overlay { MacNotice(text: issue).task(id: issue) {
        guard !issue.isEmpty else { return }
        try? await Task.sleep(nanoseconds: 2_000_000_000)
        if !Task.isCancelled { issue = "" }
      } }
  }

  private func update(removing: Bool = false) {
    var list = model.formats
    let index = list.firstIndex(of: original) ?? list.endIndex
    if index < list.count { list.remove(at: index) }
    if !removing {
      guard let suffix = FinderFormats.clean(value) else { issue = "请输入有效后缀，最长 32 字节"; return }
      guard !list.contains(where: { $0.lowercased() == suffix.lowercased() }) else { issue = "这个后缀已经存在"; return }
      list.insert(suffix, at: index)
    }
    do { try model.save(list); dismiss() } catch { issue = error.localizedDescription }
  }
}
