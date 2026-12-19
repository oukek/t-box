import SwiftUI

@available(macOS 12, *)
struct PluginDevelopmentCard: View {
  @ObservedObject var development: PluginDevelopment
  let manager: PluginManager
  let stop: () -> Void

  var body: some View {
    let manifest = development.plugin.manifest
    VStack(alignment: .leading, spacing: 9) {
      HStack {
        Label("开发模式", systemImage: "hammer.fill").foregroundColor(LauncherStyle.accent)
        Text(verbatim: manifest.name).font(.headline).lineLimit(1)
        Text(manifest.version).foregroundColor(.secondary)
        Spacer()
        Text(verbatim: manifest.keyword).font(.system(.body, design: .monospaced))
      }
      Text(verbatim: development.directory.path).lineLimit(1).truncationMode(.middle)
        .font(.system(.caption, design: .monospaced)).foregroundColor(.secondary).help(development.directory.path)
      if let issue = development.buildError {
        Label("自动运行已暂停 · " + issue, systemImage: "exclamationmark.circle").foregroundColor(.orange).lineLimit(2)
      } else {
        Text("自动刷新中 · " + manifest.runtime.name + " · 停止开发或切换账号时清除临时数据")
          .font(.callout).foregroundColor(.secondary)
      }
      HStack {
        Button { manager.test?(development.launchID) } label: { Label("试运行", systemImage: "play.fill") }
          .buttonStyle(LauncherButtonStyle(primary: true)).disabled(development.buildError != nil)
        Button("调试控制台") { manager.panel = .console(development) }
        Button("权限与详情") {
          manager.inspect(development.plugin.package, editing: true, directory: development.directory)
        }
        Spacer()
        Button("停止开发", action: stop).buttonStyle(LauncherButtonStyle(destructive: true))
      }
    }.padding(14).background(LauncherStyle.accent.opacity(0.06)).cornerRadius(13)
      .overlay(RoundedRectangle(cornerRadius: 13, style: .continuous).stroke(LauncherStyle.accent.opacity(0.24)))
  }
}

@available(macOS 12, *)
struct PluginDevelopmentConsole: View {
  @ObservedObject var development: PluginDevelopment
  let test: () -> Void
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        Label("调试控制台", systemImage: "terminal").font(.headline)
        Text(verbatim: development.plugin.manifest.name).foregroundColor(.secondary).lineLimit(1)
        Spacer()
        if let run = development.run {
          Text(verbatim: run.action + " · " + String(run.durationMS) + " ms").font(.system(.callout, design: .monospaced))
            .foregroundColor(run.issue.isEmpty ? .secondary : .orange).lineLimit(1)
        }
      }
      Text("仅保留最近一次执行。输入预览会遮盖文件、网络响应和插件偏好，输出和日志仍可能包含敏感内容。")
        .font(.callout).foregroundColor(.secondary).fixedSize(horizontal: false, vertical: true)
      ScrollView {
        VStack(alignment: .leading, spacing: 12) {
          if let error = development.buildError {
            block("构建或加载失败", error, fault: true)
          } else if let run = development.run {
            let detail = [run.issue, run.trace?.detail ?? ""].filter { !$0.isEmpty }.joined(separator: "\n")
            if !detail.isEmpty { block("异常", detail, fault: true) }
            block("日志", run.trace?.logs ?? "")
            block("输入", run.input)
            block("输出", run.trace?.output ?? "")
          } else {
            Text("试运行插件后，在这里查看输入、输出、日志和异常。")
              .foregroundColor(.secondary).frame(maxWidth: .infinity, minHeight: 200)
          }
        }.frame(maxWidth: .infinity, alignment: .leading)
      }
      HStack {
        Button("试运行", action: test).buttonStyle(LauncherButtonStyle(primary: true)).disabled(development.buildError != nil)
        Button("清空记录") { development.clearConsole() }.disabled(development.run == nil)
        Spacer()
        Button("关闭") { dismiss() }.keyboardShortcut(.cancelAction)
      }
    }.buttonStyle(LauncherButtonStyle()).padding(20).frame(width: 550, height: 460)
  }

  private func block(_ title: String, _ value: String, fault: Bool = false) -> some View {
    VStack(alignment: .leading, spacing: 5) {
      Text(title).font(.callout).fontWeight(.semibold).foregroundColor(fault ? .orange : .secondary)
      Text(verbatim: value.isEmpty ? "暂无" : value).font(.system(.caption, design: .monospaced))
        .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(10).background(Color.primary.opacity(0.045)).cornerRadius(8)
    }
  }
}
