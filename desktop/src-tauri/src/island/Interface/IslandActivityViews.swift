import SwiftUI

@available(macOS 12, *)
struct IslandCountdown: View {
  let activity: PanelActivity
  var body: some View {
    if activity.paused {
      Text(verbatim: islandClock((activity.remainingMs ?? 0) / 1000))
    } else {
      TimelineView(.periodic(from: .now, by: 1)) { context in
        Text(verbatim: islandClock(activity.end.timeIntervalSince(context.date)))
      }
    }
  }
}

@available(macOS 12, *)
struct IslandCrown: View {
  @ObservedObject var model: IslandModel
  @ObservedObject var live: IslandActivities
  @ObservedObject var music: IslandMusic
  let width: CGFloat
  init(model: IslandModel, width: CGFloat) {
    self.model = model
    self.live = model.activities
    self.music = model.music
    self.width = width
  }

  var body: some View {
    HStack(spacing: 0) {
      if width > 0 { left.frame(width: width) }
      Spacer(minLength: 0)
      if width > 0 { right.lineLimit(1).minimumScaleFactor(0.7).frame(width: width) }
    }.frame(maxWidth: .infinity, maxHeight: .infinity)
      .foregroundColor(IslandColor.mint).font(.system(size: 13, weight: .medium))
      .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(.black.opacity(width == 0 ? 0.01 : 1)).padding(.top, -12))
      .accessibilityElement(children: .ignore).accessibilityLabel("打开方舟灵动岛")
  }

  @ViewBuilder private var left: some View {
    if let volume = model.volume { Image(systemName: volume.muted ? "speaker.slash.fill" : "speaker.wave.2.fill") }
    else if music.track?.playing == true { IslandAlbum(music: music, dimension: 18) }
    else if live.focus != nil { Image(systemName: "timer").foregroundColor(IslandColor.gold) }
    else if let task = live.live.tasks.first(where: \.active) { Image(systemName: task.icon) }
    else if let item = live.pending { Image(systemName: item.icon) }
    else if let mini = model.mini {
      Image(systemName: mini.effect == "spark" ? "sparkles" : "circle.fill").id(mini)
        .transition(.scale).animation(model.motionAllowed ? .easeOut(duration: 0.24) : nil, value: mini)
    }
  }
  @ViewBuilder private var right: some View {
    if let volume = model.volume { Text(volume.muted ? "静音" : volume.percent.map { "\($0)%" } ?? "开启").font(.caption) }
    else if music.track?.playing == true {
      IslandRhythm(active:model.motionAllowed && (model.page == .rest || model.page == .glance))
    } else if let focus = live.focus {
      IslandCountdown(activity: focus).font(.system(size: 10, weight: .medium, design: .rounded)).monospacedDigit()
        .foregroundColor(IslandColor.gold)
    } else if let task = live.live.tasks.first(where: \.active) {
      Text(task.progress.map { "\($0)%" } ?? "…").font(.caption).monospacedDigit()
    } else if live.pending != nil { Circle().fill(IslandColor.mint).frame(width: 6, height: 6) }
    else if let mini = model.mini {
      VStack(spacing: 2) {
        Text(mini.text).font(.caption2)
        if let progress = mini.progress {
          Capsule().fill(IslandColor.mint).frame(width: 24 * CGFloat(progress) / 100, height: 2)
            .frame(width: 24,alignment:.leading).background(IslandColor.tile)
        }
      }
    }
  }
}

@available(macOS 12, *)
struct IslandGlance: View {
  let model: IslandModel
  @ObservedObject var music: IslandMusic
  @ObservedObject var live: IslandActivities
  @ObservedObject var monitor: MacPerformance
  var body: some View {
    HStack(spacing: 8) {
      HStack(spacing: 6) {
        if music.track != nil { IslandAlbum(music: music, dimension: 23) }
        else { Image(systemName: primary.0).font(.system(size: 18)).foregroundColor(IslandColor.gold) }
        VStack(alignment: .leading, spacing: 3) {
          Text(primary.1).font(.system(size: 12, weight: .semibold)).lineLimit(1)
          if let focus = live.focus, music.track == nil {
            IslandCountdown(activity: focus).monospacedDigit().foregroundColor(IslandColor.gold)
          } else {
            Text(primary.2).font(.system(size: 11)).lineLimit(1).foregroundColor(IslandColor.muted)
          }
        }
      }.frame(width: 98, alignment: .leading)
      Rectangle().fill(IslandColor.line).frame(width: 1, height: 25)
      IslandGauge(label: "CPU", value: monitor.snapshot.cpu, color: IslandColor.blue, small: true)
      IslandGauge(label: "内存", value: monitor.snapshot.memory?.ram.percent, color: IslandColor.mint, small: true)
      Rectangle().fill(IslandColor.line).frame(width: 1, height: 25)
      IslandRates(value: monitor.snapshot.traffic, vertical: true)
      Spacer(minLength: 0)
      Image(systemName: "chevron.down").foregroundColor(IslandColor.muted).font(.caption)
    }.padding(.horizontal, 12).contentShape(Rectangle())
      .accessibilityElement(children: .combine).accessibilityAction { model.move(.home) }
  }
  private var primary: (String, String, String) {
    if let track = music.track { return ("music.note", track.title, track.playing ? "正在播放" : "已暂停") }
    if let focus = live.focus { return ("timer", focus.title, "") }
    if let job = live.live.tasks.first(where: \.active) { return (job.icon, "后台任务", job.progress.map { "已完成 \($0)%" } ?? "进行中") }
    if let start = live.meeting?.start {
      return ("calendar", "下一项安排", start.formatted(date: .omitted, time: .shortened))
    }
    return ("square.grid.2x2", "方舟", "点按展开")
  }
}

@available(macOS 12, *)
struct IslandGauge: View {
  let label: String
  let value: Double?
  let color: Color
  var small = false
  var body: some View {
    HStack(spacing: small ? 4 : 9) {
      ZStack {
        Circle().stroke(.white.opacity(0.12), lineWidth: small ? 2.5 : 3)
        Circle().trim(from: 0, to: max(0, min(1, CGFloat(value ?? 0) / 100)))
          .stroke(color, style: .init(lineWidth: small ? 2.5 : 3, lineCap: .round)).rotationEffect(.degrees(-90))
      }.frame(width: small ? 16 : 29, height: small ? 16 : 29)
      VStack(alignment: .leading, spacing: 2) {
        Text(label).font(.system(size: small ? 10 : 11)).foregroundColor(IslandColor.muted)
        Text(MacUnits.percent(value)).font(.system(size: small ? 13 : 17, weight: .semibold, design: .rounded))
          .monospacedDigit().lineLimit(1).minimumScaleFactor(0.8)
      }.frame(minWidth: small ? 32 : 45, alignment: .leading)
    }.accessibilityElement(children: .combine)
  }
}

@available(macOS 12, *)
struct IslandRates: View {
  let value: MacTraffic?
  var vertical = false
  var body: some View {
    Group {
      if vertical { VStack(alignment: .leading, spacing: 3) { rate(true); rate(false) }.frame(width: 74, alignment: .leading) }
      else { HStack(spacing: 6) { rate(true); Spacer(minLength: 0); rate(false) } }
    }.monospacedDigit().font(.system(size: vertical ? 11 : 12, weight: .medium)).lineLimit(1).minimumScaleFactor(0.7)
  }
  private func rate(_ incoming: Bool) -> some View {
    HStack(spacing: 3) {
      Image(systemName: incoming ? "arrow.down" : "arrow.up")
      Text(value?.rate(incoming) ?? "采样中")
    }.foregroundColor(incoming ? IslandColor.mint : IslandColor.blue)
  }
}

@available(macOS 12, *)
struct IslandMetrics: View {
  let model: IslandModel
  @ObservedObject var monitor: MacPerformance
  var body: some View {
    VStack(spacing: 10) {
      Button { model.activate("monitor") } label: {
        VStack(spacing: 9) {
          HStack {
            IslandGauge(label: "CPU", value: monitor.snapshot.cpu, color: IslandColor.blue)
            Spacer(minLength: 0)
            IslandGauge(label: "内存", value: monitor.snapshot.memory?.ram.percent, color: IslandColor.mint)
          }
          MacTrafficChart(samples: monitor.snapshot.history, fitSamples: true).frame(minHeight: 22, maxHeight: 52)
          IslandRates(value: monitor.snapshot.traffic)
          Rectangle().fill(IslandColor.line).frame(height: 1)
          IslandDiskReadout(value: monitor.snapshot.disk)
        }.contentShape(Rectangle())
      }.help("查看内存排行、磁盘、温度和风扇")
      IslandMaintenance(model: model, monitor: monitor)
    }.frame(maxHeight: .infinity)
  }
}

@available(macOS 12, *)
struct IslandAlertView: View {
  let model: IslandModel
  let item: IslandAlert
  var body: some View {
    HStack(spacing: 14) {
      Image(systemName: item.icon).foregroundColor(IslandColor.mint).font(.title2)
        .frame(width: 40, height: 40).background(IslandColor.tile).cornerRadius(12)
      Button { model.handle(item, primary: false) } label: {
        VStack(alignment: .leading, spacing: 4) {
          Text(model.preferences.privateAlerts ? "方舟提醒" : item.title).font(.system(size: 14, weight: .semibold))
          Text(model.preferences.privateAlerts ? "点击查看" : item.detail).font(.callout).foregroundColor(IslandColor.muted)
        }.lineLimit(1).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
      }
      IslandButton(item.action == "join" && !model.preferences.privateAlerts ? "加入会议" : "查看",
                   item.action == "join" && !model.preferences.privateAlerts ? "video" : "arrow.up.right", color: IslandColor.mint) {
        model.handle(item, primary: !model.preferences.privateAlerts)
      }
      IslandButton("稍后提醒", "clock", iconOnly: true) {
        model.activities.snooze(item)
        model.move(.rest)
      }
    }.padding(.top, 13).padding(.horizontal, 17)
      .gesture(DragGesture(minimumDistance: 14).onEnded { value in
        if value.translation.height < -12 || abs(value.translation.width) > 48 { model.back() }
      })
  }
}
