import SwiftUI

@available(macOS 12, *)
struct MacPhotoView: View {
  @ObservedObject var model: MacPhotoSession
  let back: () -> Void
  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        Button("返回") { model.clear(); back() }.disabled(model.removing)
        Text("系统照片图库").font(.headline)
        Spacer()
        if model.progress == nil && !model.denied {
          Button("重新比较") { model.start() }.disabled(model.removing)
        }
      }
      if model.denied {
        Spacer()
        MacBlank(image: "lock", title: "请允许方舟访问照片", detail: "可以到系统设置选择允许访问的照片，也可以返回后仅选择文件夹。")
        HStack {
          Spacer()
          Button("前往系统设置") { MacSettings.open(.photos) { [weak model = model] in model?.checkPermission() } }
          Button("重新检查") { model.start() }
          Spacer()
        }
        Spacer()
      } else if let progress = model.progress {
        Spacer()
        VStack(spacing: 12) {
          ProgressView().controlSize(.small)
          Text(progress.stage)
          if progress.total > 0 {
            MacTrack(percent: Double(progress.completed) * 100 / Double(progress.total)).frame(width: 240)
            Text("\(progress.completed) / \(progress.total) 张")
          }
          Button("取消") { model.clear(); back() }
        }.frame(maxWidth: .infinity)
        Spacer()
      } else {
        Text("仅比较本机可读的照片。跳过 \(model.skipped) 张。" + (model.limited ? "已达到单次比较上限。" : ""))
          .font(.callout).foregroundColor(.secondary)
        if model.groups.isEmpty {
          MacBlank(image: "photo.on.rectangle", title: "未发现相似照片", detail: "可重新比较，或返回选择其他目录。")
            .frame(maxHeight: .infinity)
        } else {
          ScrollView {
            LazyVStack(alignment: .leading, spacing: 14) {
              ForEach(model.groups.indices, id: \.self) { i in
                let group = model.groups[i]
                Text("相似组 \(i + 1) · \(group.count) 张").font(.headline)
                LazyVGrid(columns: [.init(.adaptive(minimum: 138), spacing: 10)], spacing: 8) {
                  ForEach(group) { asset in
                    VStack(spacing: 4) {
                      Button { model.preview = asset } label: {
                        MacLibraryImage(asset: asset, edge: 300).frame(height: 105)
                      }.buttonStyle(.plain).help("查看大图")
                      HStack(spacing: 4) {
                        MacChoice(label: asset.size, on: model.selected.contains(asset.id)) { model.toggle(asset, in: group) }
                        Text(asset.size).font(.caption).lineLimit(1)
                        if asset.favorite { Image(systemName: "heart.fill").foregroundColor(.pink).font(.caption2) }
                      }
                    }.padding(6).background(LauncherStyle.accent.opacity(model.selected.contains(asset.id) ? 0.12 : 0.025))
                      .cornerRadius(9)
                  }
                }
                Divider()
              }
            }
          }.disabled(model.removing)
          HStack {
            Text("已选 \(model.selected.count) 张")
            Spacer()
            Button(model.selected.isEmpty ? "保留收藏和较高清版本" : "取消选择") { model.suggest() }
            Button(model.removing ? "处理中…" : "核对删除") { model.confirming = true }
              .buttonStyle(LauncherButtonStyle(destructive: true)).disabled(model.selected.isEmpty)
          }.disabled(model.removing)
        }
      }
    }.padding(18).buttonStyle(LauncherButtonStyle())
      .disabled(model.confirming)
      .overlay {
        if model.confirming {
          MacDecision(title: "删除已选的 \(model.selected.count) 张照片？",
            detail: "照片将从系统图库删除。如果开启 iCloud 照片，其他设备也会同步删除。相似照片不一定完全一致，请确认已经保留需要的版本。",
            confirm: "继续到系统确认", danger: true, cancel: { model.confirming = false }, perform: model.removeConfirmed)
        }
      }
      .overlay(alignment: .bottom) {
        MacNotice(text: model.message).task(id: model.message) {
          try? await Task.sleep(nanoseconds: 4_000_000_000)
          if !Task.isCancelled { model.message = "" }
        }
      }
      .sheet(item: $model.preview) { asset in
        VStack(spacing: 12) {
          MacLibraryImage(asset: asset, edge: 1200).frame(width: 500, height: 335)
          HStack {
            Text(asset.size)
            if let date = asset.date { Text(date, style: .date).foregroundColor(.secondary) }
            Spacer()
            Button("关闭") { model.preview = nil }.buttonStyle(LauncherButtonStyle()).keyboardShortcut(.cancelAction)
          }
        }.padding(18)
      }
      .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in model.checkPermission() }
  }
}

@available(macOS 12, *)
private struct MacLibraryImage: View {
  let asset: MacPhotos.Shot
  let edge: Int
  @State private var image: NSImage?
  var body: some View {
    Group {
      if let image { Image(nsImage: image).resizable().scaledToFit() }
      else { Image(systemName: "photo").foregroundColor(.secondary) }
    }.frame(maxWidth: .infinity, maxHeight: .infinity)
      .task(id: asset.id) {
        let id = asset.id
        let bitmap = await Task.detached(priority: .utility) { MacPhotos.thumbnail(id, edge: edge) }.value
        if !Task.isCancelled, let bitmap { image = NSImage(cgImage: bitmap, size: .zero) }
      }.onDisappear { image = nil }
  }
}

