import SwiftUI

@available(macOS 12, *)
struct PluginView: View {
  @ObservedObject var session: PluginSession
  var previewing = false

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack {
        Label(session.plugin.manifest.name, systemImage: "puzzlepiece.extension.fill")
        if session.development != nil {
          Text("开发模式").foregroundColor(LauncherStyle.accent).fontWeight(.semibold)
        }
        Spacer()
        if session.busy {
          ProgressView().controlSize(.small)
        }
        Text(session.plugin.manifest.runtime.name)
      }.font(.caption).foregroundColor(.secondary)
      if let response = session.output {
        if response.view.kind == .html {
          PluginWebContent(session: session).id(session.revision)
        } else {
          ScrollView {
            PanelLayout(node: response.view, fields: $session.fields,
              busy: session.busy || session.networkRequest != nil,
              copyIDs: Set(session.actions.filter { $0.type == .copy }.map(\.id)),
              invoke: { session.invoke($0) }, submit: { session.submit() })
              .frame(maxWidth: .infinity, alignment: .leading)
              .background(GeometryReader { proxy in
                Color.clear.preference(key: ContentHeight.self, value: proxy.size.height)
              })
          }.id(session.revision).onPreferenceChange(ContentHeight.self) { session.measure($0) }
        }
      } else if session.busy {
        Text("正在运行…").foregroundColor(.secondary)
      }
      if let request = session.networkRequest {
        HStack(spacing: 8) {
          VStack(alignment: .leading, spacing: 3) {
            Text("允许插件请求 " + (request.url.host ?? "") + "？").font(.callout).lineLimit(1)
            Text(verbatim: request.url.absoluteString).lineLimit(1).font(.caption).foregroundColor(.secondary)
              .help(request.url.absoluteString)
          }
          Spacer()
          Button("取消") { session.decideNetwork(allow: false) }
          Button("允许本次") { session.decideNetwork(allow: true) }.buttonStyle(LauncherButtonStyle(primary: true))
        }.buttonStyle(LauncherButtonStyle())
      }
      if !session.error.isEmpty {
        HStack {
          Image(systemName: "exclamationmark.circle")
          Text(session.error).lineLimit(2)
          Spacer()
          if session.missingPermission != nil {
            Button("管理权限") { session.permissions?() }.buttonStyle(LauncherButtonStyle(primary: true))
          } else if session.development?.buildError == nil {
            Button("重试") { session.start() }.buttonStyle(LauncherButtonStyle()).disabled(session.busy)
          }
        }.foregroundColor(.orange).font(.callout)
      }
      if !session.footerActions.isEmpty {
        Divider()
        ScrollView(.horizontal, showsIndicators: false) {
          HStack(spacing: 8) {
            ForEach(session.footerActions) { action in
              Button {
                session.invoke(action.id)
              } label: {
                HStack(spacing: 5) {
                  Text(action.title)
                  if !previewing && session.primaryID == action.id { Image(systemName: "return") }
                  else if !previewing && session.output?.alternate == action.id { Text("⇧↵") }
                }.padding(.horizontal, 10).frame(height: 30)
                  .background(LauncherStyle.accent.opacity(session.primaryID == action.id ? 0.19 : 0.08))
                  .cornerRadius(7)
              }.buttonStyle(.plain)
            }
          }
        }.frame(height: 32).disabled(session.busy || session.networkRequest != nil)
      }
    }.padding(.horizontal, 18).padding(.vertical, 12)
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }
}


private struct ContentHeight: PreferenceKey {
  static let defaultValue: CGFloat = 0
  static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

@available(macOS 12, *)
private struct PluginWebContent: View {
  let session: PluginSession
  @State private var ready = false
  var body: some View {
    ZStack {
      PluginPage(session: session, ready: $ready).opacity(ready ? 1 : 0)
      if !ready {
        ProgressView("正在加载插件界面…").controlSize(.small)
      }
    }
  }
}
