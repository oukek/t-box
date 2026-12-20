import SwiftUI

@available(macOS 12, *)
struct CompositionPanel: View {
  @ObservedObject var model: CompositionSession
  let size: CGSize

  var body: some View {
    CaptureCard(padding: 16) {
      VStack(spacing: 12) {
        HStack(spacing: 10) {
          Label("图片处理", systemImage: "photo.on.rectangle").font(.headline)
          Spacer()
          CaptureChoices(options: CompositionMode.allCases, current: model.tab, title: { $0.rawValue }) { model.tab = $0 }
            .frame(width: 263).disabled(model.busy)
          Spacer()
          CaptureIcon(title: "返回原图", symbol: "xmark", size: 26, run: model.close)
        }
        HStack(spacing: 15) {
          ZStack {
            RoundedRectangle(cornerRadius: 11).fill(Color.black.opacity(0.26))
            if let image = model.preview {
              Image(decorative: image, scale: 1).resizable().scaledToFit().padding(16)
            }
            if model.busy || (model.preview == nil && model.error.isEmpty) {
              ProgressView().controlSize(.small).padding(12).background(CaptureTheme.ink).cornerRadius(10)
            }
          }.overlay(alignment: .bottomLeading) {
            if !model.label.isEmpty {
              Text(model.label).font(.caption).monospacedDigit().padding(.horizontal, 8).padding(.vertical, 4)
                .background(Color.black.opacity(0.68)).cornerRadius(6).padding(7)
            }
          }
          ScrollView {
            VStack(alignment: .leading, spacing: 12) {
              switch model.tab {
              case .layout: arrangement
              case .frame: appearance
              case .format: formats
              }
            }.padding(.trailing, 6)
          }.frame(width: min(296, size.width * 0.51)).disabled(model.busy)
        }
        HStack(spacing: 9) {
          Text(model.error.isEmpty ? "合并后可继续标注，原有图层将合为一张图。" : model.error)
            .foregroundColor(model.error.isEmpty ? CaptureTheme.subtle : CaptureTheme.coral).font(.caption)
            .fixedSize(horizontal: false, vertical: true)
          Spacer(minLength: 0)
          Group {
            Button("合并后标注") { model.submit(.edit) }
            Button("另存 \(model.format.rawValue)…") { model.submit(.save) }
          }.buttonStyle(CaptureButtonStyle()).disabled(!model.ready)
          Button("复制图片") { model.submit(.copy) }.buttonStyle(CaptureButtonStyle(accent: CaptureTheme.mint)).disabled(!model.ready)
        }
      }.frame(width: size.width, height: size.height)
    }
  }

  private func options<T: Hashable>(_ label: String, _ key: WritableKeyPath<ImageComposition, T>,
                                     _ options: [T], labelFor: @escaping (T) -> String) -> some View {
    HStack(spacing: 6) {
      Text(label).font(.system(size: 12)).foregroundColor(CaptureTheme.subtle).frame(width: 40, alignment: .leading)
      CaptureChoices(options: options, current: model.design[keyPath: key], title: labelFor) { choice in
        model.design[keyPath: key] = choice
      }
    }
  }

  private var arrangement: some View {
    Group {
      options("方向", \.layout, ImageComposition.Layout.allCases) { $0.rawValue }
      if model.design.layout == .grid { options("列数", \.columns, [2, 3, 4]) { String($0) } }
      options("对齐", \.alignment, ImageComposition.Alignment.allCases) { $0.rawValue }
      options("间距", \.gap, [0, 8, 16, 32, 64]) { String($0) }
      HStack {
        Text("图片 · \(model.items.count) / 16").foregroundColor(CaptureTheme.subtle)
        Spacer()
        Button { model.add() } label: { Label("添加图片", systemImage: "plus") }
          .buttonStyle(CaptureButtonStyle(selected: true, compact: true)).disabled(model.items.count >= CompositionItem.limit)
      }
      VStack(spacing: 5) {
        ForEach(Array(model.items.enumerated()), id: \.element.id) { i, item in
          HStack(spacing: 5) {
            Image(decorative: item.image, scale: 1).resizable().scaledToFit().frame(width: 42, height: 40)
            VStack(alignment: .leading, spacing: 4) {
              Text(verbatim: item.name).lineLimit(1).truncationMode(.middle)
              Text("\(item.image.width) × \(item.image.height)").font(.caption).foregroundColor(CaptureTheme.subtle)
            }
            Spacer(minLength: 0)
            CaptureIcon(title: "向前移", symbol: "chevron.up", size: 23) { model.move(i, by: -1) }.disabled(i == 0)
            CaptureIcon(title: "向后移", symbol: "chevron.down", size: 23) { model.move(i, by: 1) }.disabled(i + 1 == model.items.count)
            CaptureIcon(title: "移除", symbol: "minus.circle", tint: CaptureTheme.coral, size: 23) { model.remove(i) }
              .disabled(model.items.count == 1)
          }.padding(7).background(Color.white.opacity(0.053)).cornerRadius(9)
        }
      }
      Text("按原图像素拼接，不拉伸图片。间距和留白可在「美化」中选择背景。").font(.caption)
        .foregroundColor(CaptureTheme.subtle).fixedSize(horizontal: false, vertical: true)
    }
  }

  private var appearance: some View {
    Group {
      HStack {
        Text("画布背景")
        Spacer()
        Button("还原外观") {
          var design = model.design
          design.padding = 0
          design.radius = 0
          design.shadow = false
          design.backdrop = .clear
          model.design = design
        }.buttonStyle(CaptureButtonStyle(compact: true))
      }
      LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: 3), spacing: 9) {
        ForEach(ImageComposition.Backdrop.allCases, id: \.self) { option in
          Button {
            var design = model.design
            design.backdrop = option
            if option != .clear && design.padding == 0 && design.gap == 0 { design.padding = 48 }
            model.design = design
          } label: {
            VStack(spacing: 4) {
              let colors = option.colors.map { Color(nsColor: $0.color) }
              RoundedRectangle(cornerRadius: 8)
                .fill(LinearGradient(colors: colors.isEmpty ? [.clear, .clear] : colors, startPoint: .topLeading, endPoint: .bottomTrailing))
                .frame(height: 47)
                .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(model.design.backdrop == option ? CaptureTheme.mint : .white.opacity(0.18), lineWidth: 2))
                .overlay { if colors.isEmpty { Image(systemName: "circle.slash") } }
              Text(option.rawValue).font(.caption).foregroundColor(model.design.backdrop == option ? CaptureTheme.mint : .white)
            }.contentShape(Rectangle())
          }.buttonStyle(.plain)
        }
      }
      options("留白", \.padding, [0, 24, 48, 64, 96]) { String($0) }
      options("圆角", \.radius, [0, 8, 16, 24, 40]) { String($0) }
      options("阴影", \.shadow, [false, true]) { $0 ? "开启" : "关闭" }.disabled(model.design.padding == 0)
      Text("单位为像素。设置留白后可以添加阴影。").font(.caption).foregroundColor(CaptureTheme.subtle)
    }
  }

  private var formats: some View {
    Group {
      Text("另存为文件").font(.headline)
      ForEach(CaptureImageFormat.available, id: \.self) { type in
        Button { model.format = type } label: {
          HStack {
            Image(systemName: model.format == type ? "checkmark.circle.fill" : "circle").foregroundColor(CaptureTheme.mint)
            Text(type.rawValue)
            Spacer()
            Text(type == .png || type == .tiff ? "保留透明" : "透明区域转白色").font(.caption).foregroundColor(CaptureTheme.subtle)
          }.padding(12).background(Color.white.opacity(0.055)).cornerRadius(9).contentShape(Rectangle())
        }.buttonStyle(.plain)
      }
      Text("仅影响另存文件。复制图片和截图历史使用 PNG。").font(.caption)
        .foregroundColor(CaptureTheme.subtle).lineSpacing(3).fixedSize(horizontal: false, vertical: true)
    }
  }
}
