import SwiftUI

@available(macOS 12, *)
struct IslandScriptView: View {
  @ObservedObject var service: IslandPrompter
  let model: IslandModel
  @State private var confirm: UUID?
  var body: some View {
    VStack(spacing: 10) {
      if service.editing {
        IslandEditor(placeholder: "输入稿件，第一行作为标题", text: $service.draft, limit: IslandScript.maximum)
        HStack {
          Text("仅保存在这台 Mac").font(.caption).foregroundColor(IslandColor.muted)
          Spacer()
          IslandButton("取消", compact: true) { service.editing = false; service.draft = "" }
          IslandButton("保存稿件", color: IslandColor.mint, compact: true, action: service.save)
        }
      } else if let current = service.current {
        IslandScrollText(service: service, text: current.text).id(current.id).cornerRadius(12)
        controls
      } else { library }
      if !service.message.isEmpty {
        HStack {
          Text(service.message).font(.callout).foregroundColor(IslandColor.gold)
          Spacer()
          if !service.permission.isEmpty {
            IslandButton("前往设置", compact: true) {
              model.reviewPermission(service.permission == "speech" ? .speech : .microphone)
            }
          }
        }
      }
    }.onDisappear { service.stop() }
  }
  private var library: some View {
    VStack {
      HStack {
        Text("本机稿件库  \(service.scripts.count) / 20").foregroundColor(IslandColor.muted).font(.callout)
        Spacer()
        IslandButton("新建稿件", "plus", color: IslandColor.mint, compact: true) { service.edit() }
      }
      if service.scripts.isEmpty {
        IslandEmpty(icon: "text.alignleft", text: "还没有稿件", detail: "可按固定速度滚动，也可使用本机语音跟读。")
      } else {
        ScrollView {
          ForEach(service.scripts) { script in
            HStack {
              Button {
                service.position = 0
                service.selected = script.id
                service.message = ""
              } label: {
                Label(script.title, systemImage: "play.circle").lineLimit(1)
                  .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
              }
              if confirm == script.id {
                IslandButton("取消", compact: true) { confirm = nil }
                IslandButton("确认删除", color: .red, compact: true) { service.remove(script.id); confirm = nil }
              } else {
                IslandButton("编辑", "pencil", compact: true, iconOnly: true) { service.edit(script.id) }
                IslandButton("删除", "trash", compact: true, iconOnly: true) { confirm = script.id }
              }
            }.padding(9).background(IslandColor.tile).cornerRadius(9)
          }
        }
      }
    }
  }
  private var controls: some View {
    HStack(spacing: 7) {
      IslandButton(service.playing ? "暂停" : "播放", service.playing ? "pause.fill" : "play.fill", color: IslandColor.mint, compact: true) {
        if service.speech || service.waiting { service.stop() }
        if service.position >= 1 { service.position = 0 }
        service.playing.toggle()
      }
      IslandButton("重头开始", "backward.end", compact: true, iconOnly: true) { service.position = 0 }
      IslandButton("降低速度", "minus", compact: true, iconOnly: true) { service.speed = max(8, service.speed - 4) }
      Text("\(Int(service.speed)) pt/s").monospacedDigit().frame(width: 55)
      IslandButton("加快速度", "plus", compact: true, iconOnly: true) { service.speed = min(160, service.speed + 4) }
      Spacer()
      IslandButton("缩小文字", "textformat.size.smaller", compact: true, iconOnly: true) { service.fontSize = max(16, service.fontSize - 2) }
      IslandButton("放大文字", "textformat.size.larger", compact: true, iconOnly: true) { service.fontSize = min(64, service.fontSize + 2) }
      IslandButton(service.speech || service.waiting ? "停止跟读" : "语音跟读", "mic", color: IslandColor.gold, compact: true) {
        if service.speech || service.waiting { service.stop() } else { service.followVoice() }
      }
    }
  }
}

@available(macOS 12, *)
private struct IslandScrollText: NSViewRepresentable {
  @ObservedObject var service: IslandPrompter
  let text: String
  func makeNSView(context: Context) -> ScriptScroller { ScriptScroller(service) }
  func updateNSView(_ scroll: ScriptScroller, context: Context) { scroll.update(text) }
  static func dismantleNSView(_ view: ScriptScroller, coordinator: ()) { view.pause() }
}

@available(macOS 12, *)
@MainActor
private final class ScriptScroller: NSScrollView {
  let service: IslandPrompter
  let document = NSTextView()
  var clock: Timer?
  private var size: Double = 0
  private var lastTime = Date()
  private var maximum: CGFloat { max(0, document.frame.height - contentSize.height) }
  init(_ service: IslandPrompter) {
    self.service = service
    super.init(frame: .zero)
    backgroundColor = NSColor(white: 0.06, alpha: 1)
    drawsBackground = true
    document.isEditable = false
    document.isSelectable = false
    document.drawsBackground = false
    document.isVerticallyResizable = true
    document.textContainerInset = CGSize(width: 13, height: 24)
    document.textContainer?.widthTracksTextView = true
    document.autoresizingMask = [.width]
    documentView = document
  }
  required init?(coder: NSCoder) { nil }
  override func layout() {
    super.layout()
    if abs(document.frame.width - contentSize.width) > 1 { document.setFrameSize(NSSize(width: contentSize.width, height: document.frame.height)) }
    adjust()
  }
  override func scrollWheel(with event: NSEvent) {
    if service.playing || service.speech { service.stop() }
    super.scrollWheel(with: event)
    if maximum > 0 { service.position = min(1, max(0, contentView.bounds.minY / maximum)) }
  }
  private func adjust() {
    if let container = document.textContainer, let layout = document.layoutManager {
      layout.ensureLayout(for: container)
      let height = max(contentSize.height, ceil(layout.usedRect(for: container).height) + 64)
      if abs(document.frame.height - height) > 1 { document.setFrameSize(.init(width: contentSize.width, height: height)) }
    }
    contentView.scroll(to: .init(x: 0, y: service.position * maximum))
  }

  func update(_ text: String) {
    if size != service.fontSize || document.string != text {
      size = service.fontSize
      let style = NSMutableParagraphStyle()
      style.lineSpacing = CGFloat(size * 0.32)
      document.textStorage?.setAttributedString(.init(string: text, attributes: [
        .font: NSFont.systemFont(ofSize: size, weight: .medium), .foregroundColor: NSColor.white, .paragraphStyle: style,
      ]))
    }
    adjust()
    if !service.playing { pause() }
    else if clock == nil {
      lastTime = Date()
      let timer = Timer(timeInterval: 1 / 30, repeats: true) { [weak self] _ in
        MainActor.assumeIsolated { self?.advance() }
      }
      RunLoop.main.add(timer, forMode: .common)
      clock = timer
    }
  }
  func pause() { clock?.invalidate(); clock = nil }
  private func advance() {
    guard service.playing, maximum > 0, service.position < 1 else { pause(); service.playing = false; return }
    let now = Date()
    service.position = min(1, service.position + min(0.1, now.timeIntervalSince(lastTime)) * service.speed / maximum)
    lastTime = now
  }
}
