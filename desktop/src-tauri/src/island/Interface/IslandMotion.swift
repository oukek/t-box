import SwiftUI

@available(macOS 12, *)
extension IslandModel {
  var motionAllowed: Bool {
    !preferences.reduceMotion && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
      && !ProcessInfo.processInfo.isLowPowerModeEnabled
      && ProcessInfo.processInfo.thermalState.rawValue < 2 && page != .edit
  }
}

// Decorative playback indicator. Never opens the microphone or a system audio stream.
@available(macOS 12, *)
struct IslandRhythm: View {
  let active: Bool
  var body: some View {
    TimelineView(.animation(minimumInterval: 0.125, paused: !active)) { context in
      HStack(alignment: .center, spacing: 2) {
        ForEach(0..<4, id: \.self) { i in
          Capsule().fill(IslandColor.gold).frame(
            width: 2.5,
            height: 9 + 5 * sin(context.date.timeIntervalSinceReferenceDate * 7 + Double(i) * 2))
        }
      }.frame(height: 16)
    }
  }
}

@available(macOS 12, *)
struct IslandSky: View {
  let symbol: String
  let active: Bool
  let size: CGFloat
  var body: some View {
    let snow = symbol.contains("snow")
    let rain = symbol.contains("rain")
    TimelineView(.animation(minimumInterval: 0.15, paused: !active)) { context in
      let time = active ? context.date.timeIntervalSinceReferenceDate : 0
      ZStack {
        Image(systemName: symbol).symbolRenderingMode(.multicolor).font(.system(size: size))
          .offset(y: 2 * sin(time * 1.6))
        if active && (rain || snow) {
          ForEach(0..<5, id: \.self) { i in
            let phase = (time * (snow ? 0.65 : 1.5) + Double(i) * 0.37).truncatingRemainder(
              dividingBy: 1)
            Capsule().fill(snow ? Color.white : IslandColor.blue)
              .frame(width: 2, height: snow ? 2 : 5).opacity(1 - phase)
              .offset(x: CGFloat(i - 2) * 6, y: size / 2 + CGFloat(phase) * 12)
          }
        }
      }
    }
  }
}
