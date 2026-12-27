import SwiftUI

@available(macOS 12, *)
struct IslandMaintenance: View {
  let model: IslandModel
  @ObservedObject var monitor: MacPerformance
  var body: some View {
    HStack(spacing: 6) {
      let remaining = max(0, Int(ceil(monitor.readyAt.timeIntervalSinceNow)))
      IslandButton(monitor.releasing ? "释放中…" : remaining > 0 ? "\(remaining) 秒" : "释放内存",
                   "sparkles", color: IslandColor.mint, compact: true) { monitor.releaseMemory() }
        .disabled(monitor.releasing || remaining > 0)
      IslandButton("清理垃圾", "trash", compact: true) { model.startCleanup?() }
        .help("先扫描所选范围，确认后才会移到废纸篓")
    }.onChange(of: monitor.message) { text in
      if !text.isEmpty && model.page == .home { model.notify(text) }
    }
  }
}

@available(macOS 12, *)
struct IslandDiskReadout: View {
  let value: MacCapacity?
  var body: some View {
    VStack(spacing: 7) {
      HStack {
        Text("磁盘可用").foregroundColor(IslandColor.muted)
        Spacer()
        Text(value.map { $0.freeLabel + " / " + MacUnits.size($0.total) } ?? "—").monospacedDigit()
      }.font(.system(size: 12)).lineLimit(1).minimumScaleFactor(0.8)
      MacTrack(percent: value?.percent.map { 100 - $0 }, color: IslandColor.mint)
    }.help(value?.availability ?? "磁盘空间")
  }
}

@available(macOS 12, *)
struct IslandSmallWidget: View {
  let model: IslandModel
  @ObservedObject var monitor: MacPerformance
  let key: String
  var body: some View {
    let module = model.module(key)
    VStack(alignment: .leading, spacing: 10) {
      Label(module.title, systemImage: module.icon).font(.system(size: 13, weight: .semibold))
      Spacer(minLength: 0)
      switch key {
      case "clock":
        TimelineView(.periodic(from: .now, by: 1)) { tick in
          HStack(alignment: .firstTextBaseline) {
            Text(tick.date, format: .dateTime.hour().minute().second()).font(.system(size: 27, weight: .medium, design: .rounded)).monospacedDigit()
            Spacer()
            Text(tick.date, format: .dateTime.month().day().weekday()).foregroundColor(IslandColor.muted)
          }.lineLimit(1).minimumScaleFactor(0.68)
        }
      case "disk":
        Button { model.choose?(MacTool.space.id) } label: { IslandDiskReadout(value: monitor.snapshot.disk) }
      case "rates":
        MacTrafficChart(samples: monitor.snapshot.history, fitSamples: true).frame(height: 40)
        IslandRates(value: monitor.snapshot.traffic)
      case "memory":
        Text("压力 " + (monitor.snapshot.memory?.state ?? "采样中") + "   ·   " + MacUnits.percent(monitor.snapshot.memory?.ram.percent))
          .foregroundColor(IslandColor.mint).monospacedDigit()
        IslandMaintenance(model: model, monitor: monitor)
      case "thermal":
        let sensors = monitor.snapshot.sensors
        HStack {
          Label(sensors.cpu.map { "\(Int($0.rounded())) °C" } ?? "未提供", systemImage: "cpu")
          Spacer()
          Label(sensors.fanless ? "无风扇" : sensors.fans.max().map { "\($0) rpm" } ?? "未提供", systemImage: "wind")
        }.monospacedDigit().foregroundColor(IslandColor.blue)
      default:
        HStack {
          ForEach(model.shortcutCatalog.filter { ["launcher", "capture", "show", "compose"].contains($0.id) }) { item in
            IslandButton(item.title, item.icon, iconOnly: true) { model.activate(item.id) }.help(item.title)
          }
        }
      }
      Spacer(minLength: 0)
    }.frame(maxWidth: .infinity, alignment: .leading)
  }
}
