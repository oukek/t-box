import ScreenCaptureKit
import SwiftUI

@available(macOS 12, *)
@MainActor
final class IslandWindowPreview: ObservableObject {
  struct Source: Identifiable {
    let id: CGWindowID
    let title: String
    let pid: pid_t
  }
  @Published var sources = [Source]()
  @Published var frame: CGImage?
  @Published var message = "选择一个窗口，画面仅在本机显示"
  @Published var crop: CGRect?
  @Published var active: Source?
  private var task: Task<Void, Never>?
  func stop() {
    task?.cancel()
    task = nil
    frame = nil
    crop = nil
    active = nil
    sources.removeAll()
    message = "选择一个窗口，画面仅在本机显示"
  }
  func scan() {
    stop()
    guard #available(macOS 12.3, *) else {
      message = "需要 macOS 12.3 或以上版本"
      return
    }
    guard CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess() else {
      message = "请在系统设置中允许屏幕录制"
      return
    }
    task = Task { [weak self] in
      do {
        let content = try await SCShareableContent.excludingDesktopWindows(
          true, onScreenWindowsOnly: true)
        try Task.checkCancellation()
        self?.sources = content.windows.compactMap { w in
          guard let app = w.owningApplication,
            app.processID != ProcessInfo.processInfo.processIdentifier,
            w.windowLayer == 0, w.frame.width > 80, w.frame.height > 80
          else { return nil }
          return Source(
            id: w.windowID, title: app.applicationName + " · " + (w.title ?? ""), pid: app.processID
          )
        }
        if self?.sources.isEmpty == true { self?.message = "没有可用窗口" }
      } catch { if !Task.isCancelled { self?.message = "无法列出窗口，请检查录屏权限" } }
    }
  }
  func watch(_ source: Source) {
    guard #available(macOS 12.3, *), sources.contains(where: { $0.id == source.id }) else { return }
    stop()
    active = source
    message = "正在读取窗口…"
    task = Task { [weak self] in
      do {
        let content = try await SCShareableContent.excludingDesktopWindows(
          true, onScreenWindowsOnly: true)
        try Task.checkCancellation()
        guard
          let window = content.windows.first(where: {
            $0.windowID == source.id && $0.owningApplication?.processID == source.pid
          }),
          window.frame.width > 0
        else { throw CaptureFailure("窗口已关闭") }
        let filter = SCContentFilter(desktopIndependentWindow: window)
        let factor = min(1, 960 / window.frame.width, 620 / max(1, window.frame.height))
        let size = CGSize(
          width: max(1, window.frame.width * factor), height: max(1, window.frame.height * factor))
        while !Task.isCancelled, self?.active?.id == source.id {
          let image = try await ScreenSource.capture(filter: filter, pixels: size)
          try Task.checkCancellation()
          self?.frame = self?.crop.flatMap { image.cropping(to: $0) } ?? image
          try await Task.sleep(
            nanoseconds: ProcessInfo.processInfo.isLowPowerModeEnabled
              ? 3_000_000_000 : 1_000_000_000)
        }
      } catch {
        if !Task.isCancelled {
          self?.stop()
          self?.message = "窗口不可用，已停止预览"
        }
      }
    }
  }
}

@available(macOS 12, *)
struct IslandMirrorView: View {
  @ObservedObject var service: IslandWindowPreview
  let model: IslandModel
  var compact: Bool
  @State private var selection: CGRect?
  var body: some View {
    VStack {
      if let frame = service.frame {
        Image(decorative: frame, scale: 1).resizable().aspectRatio(contentMode: .fit)
          .overlay(
            GeometryReader { area in
              Color.clear.contentShape(Rectangle()).gesture(
                DragGesture(minimumDistance: 5).onChanged { event in
                  guard service.crop == nil else { return }
                  selection = CGRect(
                    x: event.startLocation.x, y: event.startLocation.y,
                    width: event.translation.width, height: event.translation.height
                  ).standardized.intersection(CGRect(origin: .zero, size: area.size))
                }.onEnded { _ in
                  defer { selection = nil }
                  guard let box = selection, box.width > 8, box.height > 8 else { return }
                  service.crop =
                    box.applying(
                      .init(
                        scaleX: CGFloat(frame.width) / area.size.width,
                        y: CGFloat(frame.height) / area.size.height)
                    ).integral
                }
              ).onTapGesture(count: 2) {
                guard let pid = service.active?.pid else { return }
                model.move(.rest)
                NSRunningApplication(processIdentifier: pid)?.activate(options: [])
              }
              if let box = selection {
                Rectangle().stroke(IslandColor.mint, lineWidth: 2).frame(
                  width: box.width, height: box.height
                ).position(x: box.midX, y: box.midY).allowsHitTesting(false)
              }
            })
        HStack {
          IslandButton(service.crop == nil ? "拖动框选" : "恢复全图", compact: true) { service.crop = nil }
          IslandButton("停止", compact: true) { service.stop() }
          if !compact { Text("双击返回应用 · 收起时停止").font(.caption) }
        }
      } else {
        Text(service.message).foregroundColor(IslandColor.muted)
        IslandButton("选择窗口", "macwindow") {
          if compact { model.activate("native.mirror") }
          service.scan()
        }
        if !compact {
          if !CGPreflightScreenCaptureAccess() {
            IslandButton("前往屏幕录制设置", compact: true) { model.reviewPermission(.screen) }
          }
          ScrollView {
            ForEach(service.sources) { source in
              Button {
                service.watch(source)
              } label: {
                Text(source.title).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
                  .padding(8).background(IslandColor.tile)
              }
            }
          }
        }
      }
    }
  }
}
