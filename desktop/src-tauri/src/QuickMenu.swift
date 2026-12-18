import SwiftUI

struct QuickRow: Identifiable, Decodable {
  let id: String
  let title: String
  let detail: String
  let shortcut: String
  let pinned: Bool
  let icon: String?
}

final class QuickMenuState: ObservableObject {
  @Published var rows: [QuickRow] = []
  @Published var options: [String: Bool] = [:]
  var searchable: Bool { options["search"] != false && !rows.isEmpty }
  var show: Bool { options["show"] != false }
  var quit: Bool { options["quit"] != false }
  @Published var query = ""
  var choose: ((String) -> Void)?
}

struct QuickMenu: View {
  @ObservedObject var state: QuickMenuState
  private var results: [QuickRow] {
    let query = state.searchable ? state.query.trimmingCharacters(in: .whitespaces) : ""
    return state.rows.filter { query.isEmpty ? $0.pinned : $0.title.localizedCaseInsensitiveContains(query) }
  }
  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        Text("方舟").font(.headline)
        Spacer()
        Button { state.choose?("configure") } label: { Image(systemName: "gearshape") }.help("菜单栏与快捷键")
      }
      if state.searchable {
        HStack {
          Image(systemName: "magnifyingglass").foregroundColor(.secondary)
          TextField("搜索应用或操作", text: $state.query, onCommit: {
            if let first = results.first { state.choose?(first.id) }
          }).textFieldStyle(PlainTextFieldStyle())
        }.padding(9).background(Color.primary.opacity(0.06)).cornerRadius(8)
      }
      if !results.isEmpty || (state.searchable && !state.query.isEmpty) {
        ScrollView {
          LazyVStack(spacing: 2) {
            if results.isEmpty { Text("没有匹配的入口").foregroundColor(.secondary).padding() }
            ForEach(results) { row in
              QuickMenuButton(row: row) { state.choose?(row.id) }
            }
          }
        }.frame(height: min(320, CGFloat(max(1, results.count)) * 42))
      }
      if state.show || state.quit {
        Divider()
        HStack {
          if state.show { Button("打开方舟") { state.choose?("show") } }
          Spacer()
          if state.quit { Button("退出方舟") { state.choose?("quit") }.foregroundColor(.secondary) }
        }
      }
    }.buttonStyle(PlainButtonStyle()).padding(16).frame(width: 324)
  }
}

private struct QuickMenuButton: View {
  let row: QuickRow
  let run: () -> Void
  @State private var hover = false
  var body: some View {
    Button(action: run) {
      HStack(spacing: 10) {
        if let icon = row.icon, let data = Data(base64Encoded: icon), let image = NSImage(data: data) {
          Image(nsImage: image).resizable().scaledToFit().frame(width: 26, height: 26).cornerRadius(6)
        } else {
          Image(systemName: row.id.hasPrefix("app:") ? "square.grid.2x2" : "bolt.fill")
            .frame(width: 26, height: 26).foregroundColor(.accentColor)
        }
        Text(row.title).lineLimit(1)
        Spacer()
        Text(row.detail).font(.caption).foregroundColor(.accentColor)
        Text(row.shortcut).font(.caption).foregroundColor(.secondary)
      }.padding(.horizontal, 8).frame(height: 40).contentShape(Rectangle())
        .background(Color.accentColor.opacity(hover ? 0.12 : 0)).cornerRadius(7)
    }.onHover { hover = $0 }
  }
}
