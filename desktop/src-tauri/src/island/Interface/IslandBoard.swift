import SwiftUI
import UniformTypeIdentifiers

@available(macOS 12, *)
@MainActor
extension IslandModel {
  func arrange(_ key: String, column: Int, before: String? = nil, removing: Bool = false) {
    guard page == .edit else { return }
    var next = editor.draft.layout
    guard next.stacks.indices.contains(column) else { return }
    if removing {
      next.stacks[column].removeAll { $0 == key }
    } else {
      guard catalog.contains(where: { $0.id == key }) else { return }
      next.insert(key, column: column, before: before)
      guard next.height(column) + IslandLayout.chrome <= maximumHeight else {
        notify("这一列已超过屏幕高度，请换一列或移除模块")
        return
      }
    }
    editor.draft.stacks = next.stacks
    editor.slot = column
    refreshOverview()
  }
}

@available(macOS 12, *)
extension IslandLayoutDraft {
  static let transfer = "com.ark.island.column"
  func drag(_ key: String) -> NSItemProvider {
    let provider = NSItemProvider()
    let data = Data((token.uuidString + "." + key).utf8)
    provider.registerDataRepresentation(forTypeIdentifier: Self.transfer, visibility: .ownProcess) { done in
      done(data, nil)
      return nil
    }
    return provider
  }
}

/// Editor and live dashboard share the same cells, widths, and session slots.
@available(macOS 12, *)
struct IslandBoard: View {
  @ObservedObject var model: IslandModel
  var editing = false

  var body: some View {
    GeometryReader { area in
      let width = min(area.size.width, model.layout.size.width)
      HStack(alignment: .top, spacing: 0) {
        ForEach(0..<3, id: \.self) { index in
          if index > 0 { Rectangle().fill(IslandColor.line).frame(width: 1).padding(.vertical, 4) }
          IslandStack(model: model, editor: model.editor, column: index, editing: editing)
            .frame(width: model.layout.width(index, available: width))
        }
      }.frame(width: width, height: area.size.height).frame(maxWidth: .infinity)
    }
  }
}

@available(macOS 12, *)
private struct IslandStack: View {
  @ObservedObject var model: IslandModel
  @ObservedObject var editor: IslandLayoutDraft
  let column: Int
  let editing: Bool
  @State private var target: Int?
  private var keys: [String] { model.layout.stacks[column] }

  var body: some View {
    VStack(spacing: 6) {
      if editing {
        Button { editor.slot = column } label: {
          HStack {
            Text(["左栏", "中栏", "右栏"][column])
            Spacer()
            Text("\(Int(model.layout.height(column))) / \(Int(model.maximumHeight - IslandLayout.chrome)) pt")
              .monospacedDigit()
          }.font(.caption).foregroundColor(editor.slot == column ? IslandColor.mint : IslandColor.muted)
            .padding(.horizontal, 10).frame(height: 24).background(IslandColor.tile).cornerRadius(7)
        }
      }
      GeometryReader { area in
        ScrollView(.vertical, showsIndicators: false) {
          VStack(spacing: 0) {
            ForEach(Array(keys.enumerated()), id: \.element) { row, key in
              if row > 0 { Rectangle().fill(IslandColor.line).frame(height: 1).padding(.vertical, 8.5).padding(.horizontal, 16) }
              cell(key, row: row)
            }
            if editing {
              dropZone(keys.count).frame(minHeight: 34).overlay(
                Text("＋ 拖到这里添加").font(.caption).foregroundColor(IslandColor.muted).allowsHitTesting(false))
            }
          }.frame(minHeight: area.size.height, alignment: .top)
        }
      }
    }.background(editing && editor.slot == column ? IslandColor.mint.opacity(0.035) : Color.clear)
  }

  @ViewBuilder private func cell(_ key: String, row: Int) -> some View {
    let panel = IslandColumn(model: model, key: model.resolve(key), slot: IslandLayout.slot(column, row))
      .padding(.horizontal, key == "month" ? 0 : 18)
      .frame(height: IslandLayout.height(key)).clipped()
    if editing {
      panel.allowsHitTesting(false).accessibilityHidden(true)
        .overlay(VStack(spacing: 0) { dropZone(row); dropZone(row + 1) }
          .contentShape(Rectangle()).onDrag { editor.drag(key) })
        .overlay(alignment: .topTrailing) {
          Button { model.arrange(key, column: column, removing: true) } label: {
            Image(systemName: "minus.circle.fill").font(.system(size: 17)).foregroundColor(.white)
              .background(Circle().fill(Color.black)).padding(4)
          }.help("移除" + model.module(key).title)
        }
        .overlay(alignment: .top) { marker(row) }
        .overlay(alignment: .bottom) { marker(row + 1) }
        .background(IslandColor.tile).cornerRadius(10)
    } else { panel }
  }

  @ViewBuilder private func marker(_ row: Int) -> some View {
    if target == row { Capsule().fill(IslandColor.mint).frame(height: 3).allowsHitTesting(false) }
  }

  private func dropZone(_ row: Int) -> some View {
    Rectangle().fill(target == row ? IslandColor.mint.opacity(0.11) : Color.clear).contentShape(Rectangle())
      .onDrop(of: [IslandLayoutDraft.transfer], isTargeted: Binding(get: { target == row }, set: {
        if $0 { target = row } else if target == row { target = nil }
      })) { items in
        guard let item = items.first else { return false }
        let anchor = keys.indices.contains(row) ? keys[row] : nil
        let prefix = editor.token.uuidString + "."
        _ = item.loadDataRepresentation(forTypeIdentifier: IslandLayoutDraft.transfer) { data, _ in
          guard let data, let text = String(data: data, encoding: .utf8), text.hasPrefix(prefix) else { return }
          DispatchQueue.main.async {
            guard model.editor === editor else { return }
            model.arrange(String(text.dropFirst(prefix.count)), column: column, before: anchor)
          }
        }
        return true
      }
  }
}
