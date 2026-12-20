import SwiftUI

@available(macOS 12, *)
struct MacDiskBreakdown: View {
  @ObservedObject var model: MacReviewSession
  let rows: [MacDiskRow]
  @State private var diagram = true
  @State private var filter = ""
  @State private var hover: String?
  private var total: Int64 { rows.reduce(0) { $0 + $1.allocated } }
  private let colors = [LauncherStyle.accent, Color.blue, Color.indigo, Color.orange, Color.pink, Color.mint, Color.purple]
  var body: some View {
    let sum = total
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        MacPill(name: "分布图", selected: diagram) { diagram = true }
        MacPill(name: "列表", selected: !diagram) { diagram = false }
        Spacer()
        MacFilter(prompt: "筛选当前目录", text: $filter).frame(maxWidth: 205)
      }
      if diagram {
        MacCard(spacing: 8) {
          HStack(alignment: .firstTextBaseline) {
            Text(MacUnits.size(sum)).font(.system(size: 23, weight: .semibold, design: .rounded))
            Text("磁盘分配大小").font(.caption).foregroundColor(.secondary)
            Spacer()
            Text("\(rows.count) 项").foregroundColor(.secondary)
          }
          GeometryReader { proxy in
            HStack(spacing: 0) {
              ForEach(Array(rows.prefix(7).enumerated()), id: \.element.id) { index, row in
                Button { activate(row) } label: {
                  colors[index].opacity(hover == nil || hover == row.id ? 0.9 : 0.35)
                    .frame(width: proxy.size.width * CGFloat(row.allocated) / CGFloat(max(1, sum)))
                }.buttonStyle(.plain).onHover { hover = $0 ? row.id : nil }
                  .help(row.url.lastPathComponent + " · " + MacUnits.size(row.allocated))
              }
              Color.primary.opacity(0.12)
            }.clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
          }.frame(height: 28)
          Text("统计本地分配块。稀疏文件、APFS 共享块与快照会影响实际可释放量。")
            .font(.caption).foregroundColor(.secondary)
        }
      }
      let shown = rows.enumerated().filter { filter.isEmpty || $0.element.url.lastPathComponent.localizedCaseInsensitiveContains(filter) }
      ScrollView {
        LazyVStack(spacing: 0) {
          ForEach(shown, id: \.element.id) { i, row in
            let color = i < colors.count ? colors[i] : .secondary
            HStack(spacing: 10) {
              Button { activate(row) } label: {
                HStack(spacing: 12) {
                  Image(systemName: row.folder ? "folder.fill" : "doc.fill")
                    .foregroundColor(color).frame(width: 21)
                  VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: row.url.lastPathComponent).lineLimit(1).truncationMode(.middle)
                    Text(row.folder ? "\(row.files) 个文件" : "文件大小 " + MacUnits.size(row.bytes))
                      .font(.caption).foregroundColor(.secondary)
                  }
                  Spacer()
                  let fraction = Double(row.allocated) * 100 / Double(max(sum, 1))
                  MacTrack(percent: fraction, color: color).frame(maxWidth: 110)
                  Text(MacUnits.percent(fraction)).frame(width: 45, alignment: .trailing).foregroundColor(.secondary)
                  Text(MacUnits.size(row.allocated)).frame(width: 83, alignment: .trailing)
                  Image(systemName: row.folder ? "chevron.right" : "magnifyingglass").font(.caption).foregroundColor(.secondary)
                }.contentShape(Rectangle())
              }.buttonStyle(.plain).help(row.url.path)
              Button { NSWorkspace.shared.activateFileViewerSelecting([row.url]) } label: {
                Image(systemName: "folder").frame(width: 25, height: 28)
              }.buttonStyle(.plain).help("在访达中显示")
            }.padding(.vertical, 7).padding(.horizontal, 8)
              .background(color.opacity(hover == row.id ? 0.12 : 0)).cornerRadius(8)
              .onHover { hover = $0 ? row.id : nil }
            Divider()
          }
        }
      }
    }
  }

  private func activate(_ row: MacDiskRow) {
    if row.folder { model.descend(row) }
    else { NSWorkspace.shared.activateFileViewerSelecting([row.url]) }
  }
}

