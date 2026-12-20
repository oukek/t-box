import SwiftUI

@available(macOS 12, *)
@MainActor
final class CaptureCountdown: ObservableObject {
  @Published private(set) var remaining: Int
  let panel = CapturePanel(frame: .zero)
  private var timer: Timer?
  var ended: ((Bool) -> Void)?
  init(seconds: Int) { remaining = max(0, seconds) }

  func show(screen: CGRect, recording: Bool, ended: @escaping (Bool) -> Void) {
    self.ended = ended
    guard remaining > 0 else { finish(true); return }
    panel.host(CountdownCard(countdown: self, recording: recording), centeredOn: CGPoint(x: screen.midX, y: screen.maxY - 54), in: screen)
    panel.dismiss = { [weak self] in self?.finish(false) }
    panel.orderFrontRegardless()
    let start = ProcessInfo.processInfo.systemUptime
    let seconds = Double(remaining)
    let tick = Timer(timeInterval: 0.1, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated {
        guard let self else { return }
        let value = Int(ceil(seconds - (ProcessInfo.processInfo.systemUptime - start)))
        if value <= 0 { self.finish(true) }
        else if value != self.remaining { self.remaining = value }
      }
    }
    timer = tick
    RunLoop.main.add(tick, forMode: .common)
  }

  func finish(_ success: Bool) {
    let callback = ended
    invalidate()
    callback?(success)
  }

  func invalidate() {
    timer?.invalidate()
    timer = nil
    ended = nil
    panel.close()
    panel.contentView = nil
  }
}

@available(macOS 12, *)
private struct CountdownCard: View {
  @ObservedObject var countdown: CaptureCountdown
  let recording: Bool
  var body: some View {
    CaptureCard(padding: 9) {
      HStack(spacing: 12) {
        Image(systemName: recording ? "video" : "timer").foregroundColor(recording ? CaptureTheme.coral : CaptureTheme.mint)
        Text("\(countdown.remaining) 秒后" + (recording ? "录制" : "截图")).monospacedDigit().frame(minWidth: 78)
        Button("立即开始") { countdown.finish(true) }.buttonStyle(CaptureButtonStyle(compact: true))
        CaptureIcon(title: "取消", symbol: "xmark", size: 25) { countdown.finish(false) }
      }
    }
  }
}
