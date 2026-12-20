import SwiftUI

@available(macOS 12, *)
struct ClipboardKeys: View {
  @ObservedObject var history: ClipboardHistory
  var body: some View {
    if history.current != nil {
      LauncherKey("↑ ↓", "选择")
      LauncherKey("↩", "复制")
    }
  }
}

@available(macOS 12, *)
struct ClipboardView: View {
  @ObservedObject var history: ClipboardHistory
  @State private var confirming = false

  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 10) {
        Label("剪贴板历史", systemImage: "doc.on.clipboard").font(.system(size: 14, weight: .semibold))
        Text(history.enabled ? (history.needsAccess ? "手动读取" : "记录中") : "未在记录")
          .font(.caption).foregroundColor(history.enabled && !history.needsAccess ? LauncherStyle.accent : .secondary)
        Spacer()
        if confirming {
          Text("清空当前历史？").font(.callout)
          Button("取消") { confirming = false }
          Button("确认清空") { confirming = false; history.remove() }.buttonStyle(LauncherButtonStyle(destructive: true))
        } else {
          if history.hasRecords {
            Button("清空") { confirming = true }
          }
          if history.needsAccess {
            Button("读取当前内容") { history.readCurrent() }.buttonStyle(LauncherButtonStyle(primary: true))
          }
          if history.configured {
            Button(history.enabled ? "暂停记录" : "恢复记录") { history.setEnabled(!history.enabled) }
          }
        }
      }.padding(.horizontal, 18).frame(height: 48).buttonStyle(LauncherButtonStyle())
      Divider()
      if history.needsAccess {
        Text("如需自动记录，请在系统设置中搜索「粘贴」，将方舟设为「始终允许」。")
          .font(.callout).foregroundColor(.secondary).padding(.horizontal).frame(maxWidth: .infinity, minHeight: 32)
          .background(LauncherStyle.accent.opacity(0.08))
      }
      if let item = history.current {
        HStack(spacing: 0) {
          list.frame(width: 278)
          Divider()
          VStack(spacing: 12) {
            HStack {
              Text(item.detail)
              Spacer()
              if !Calendar.current.isDateInToday(item.date) { Text(item.date, style: .date) }
              Text(item.date, style: .time)
            }.font(.callout).foregroundColor(.secondary)
            if item.thumbnail != nil {
              if let image = history.preview ?? item.thumbnail.flatMap(NSImage.init(data:)) {
                Image(nsImage: image).resizable().scaledToFit()
                  .frame(maxWidth: .infinity, maxHeight: .infinity)
                  .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                  .accessibilityLabel("图片预览，" + item.detail)
              }
            } else {
              ScrollView {
                Text(verbatim: item.text ?? "").textSelection(.enabled).font(.system(size: 15))
                  .lineSpacing(4).frame(maxWidth: .infinity, alignment: .topLeading)
              }.id(item.id)
            }
            if item.thumbnail != nil && history.openImage != nil {
              HStack {
                Button { history.editImage(recognize: false) } label: { Label("标注图片", systemImage: "pencil.tip") }
                Button { history.editImage(recognize: true) } label: { Label("提取文字", systemImage: "text.viewfinder") }
              }.buttonStyle(LauncherButtonStyle()).disabled(history.copying)
            }
            HStack {
              Text(history.notice.isEmpty ? "本机加密保存 · 最多 50 条" : history.notice)
                .font(.caption).foregroundColor(.secondary)
              Spacer()
              Button { history.remove(item.id) } label: { Image(systemName: "trash") }
                .buttonStyle(LauncherButtonStyle()).help("删除这条记录").accessibilityLabel("删除这条记录")
              Button { history.copy() } label: { Label("复制", systemImage: "doc.on.doc") }
                .buttonStyle(LauncherButtonStyle(primary: true))
            }
          }.padding(18).frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color.primary.opacity(0.025))
        }
      } else {
        empty
      }
    }
  }

  private var empty: some View {
    VStack(spacing: 12) {
      Image(systemName: "doc.on.clipboard").font(.system(size: 34, weight: .light)).foregroundColor(LauncherStyle.accent)
      if !history.ready || history.loading {
        Text("正在读取本机记录…").font(.callout).foregroundColor(.secondary)
      } else if !history.notice.isEmpty {
        Text(history.notice).font(.callout).foregroundColor(.secondary)
        Button("重新读取") { history.reload() }.buttonStyle(LauncherButtonStyle(primary: true))
      } else if !history.configured {
        Text("找回最近复制的文字和图片").font(.title3.weight(.semibold))
        Text("开启后读取当前及之后复制的内容，最多保留 50 条。\n仅在本机加密保存，超过上限自动删除最早的记录。\n请在复制密码等敏感内容前暂停记录。")
          .font(.callout).foregroundColor(.secondary).multilineTextAlignment(.center).lineSpacing(4)
        Button("开启剪贴板历史") { history.setEnabled(true) }.buttonStyle(LauncherButtonStyle(primary: true))
      } else if !history.enabled && !history.hasRecords {
        Text("剪贴板记录已暂停").font(.title3.weight(.semibold))
        Text("恢复后只记录新复制的内容。").font(.callout).foregroundColor(.secondary)
      } else {
        Text(history.filtered ? "没有匹配的记录" : "还没有剪贴板记录").font(.title3.weight(.semibold))
        Text(history.filtered ? "试试其他关键词" : "复制文字或图片后，在这里预览和再次复制。")
          .font(.callout).foregroundColor(.secondary)
      }
    }.frame(maxWidth: .infinity, maxHeight: .infinity)
  }

  private var list: some View {
    ScrollViewReader { proxy in
      ScrollView {
        LazyVStack(spacing: 3) {
          ForEach(history.entries) { entry in
            Button {
              history.highlight(entry.id)
              if let event = NSApp.currentEvent, event.type == .leftMouseUp, event.clickCount == 2 { history.copy() }
            } label: {
              HStack(spacing: 11) {
                if let bytes = entry.thumbnail, let image = NSImage(data: bytes) {
                  Image(nsImage: image).resizable().scaledToFill().frame(width: 33, height: 33).cornerRadius(6)
                } else {
                  Image(systemName: "text.alignleft").font(.system(size: 16, weight: .medium))
                    .frame(width: 33, height: 33).foregroundColor(LauncherStyle.accent)
                    .background(LauncherStyle.accent.opacity(0.085)).cornerRadius(7)
                }
                VStack(alignment: .leading, spacing: 4) {
                  Text(verbatim: entry.summary).font(.system(size: 14, weight: .medium)).lineLimit(1)
                  Text(entry.detail).font(.caption).foregroundColor(.secondary).lineLimit(1)
                }
                Spacer(minLength: 0)
              }.padding(.horizontal, 10).frame(height: 53).contentShape(Rectangle())
                .background(LauncherStyle.accent.opacity(entry.id == history.selected ? 0.16 : 0))
                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            }.buttonStyle(.plain).id(entry.id)
          }
        }.padding(8)
      }.onChange(of: history.selected) { id in if let id { proxy.scrollTo(id) } }
    }
  }
}
