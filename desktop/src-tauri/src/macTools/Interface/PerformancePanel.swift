import SwiftUI

@available(macOS 12, *)
private struct Readout: View {
  let label: String
  let value: String
  let symbol: String
  var detail: String?
  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Label(label, systemImage: symbol).font(.system(size: 11.5)).foregroundColor(.secondary).lineLimit(1)
      Text(verbatim: value).font(.system(size: 16, weight: .semibold, design: .rounded)).monospacedDigit()
        .lineLimit(1).minimumScaleFactor(0.72)
    }.frame(maxWidth: .infinity, alignment: .leading).help(detail ?? label)
  }
}

@available(macOS 12, *)
struct MacTrafficChart: View {
  let samples: [MacTraffic]
  var fitSamples = false
  let download = LauncherStyle.accent
  let upload = Color.blue
  var body: some View {
    Canvas { context, size in
      let maxValue = CGFloat(max(1024, samples.map { max($0.incoming, $0.outgoing) }.max() ?? 0))
      let capacity = fitSamples ? max(2, samples.count) : max(60, samples.count)
      let step = size.width / CGFloat(capacity - 1)
      let firstX = step * CGFloat(capacity - samples.count)
      for isDown in [true, false] {
        var path = Path()
        let color = isDown ? download : upload
        for (i, sample) in samples.enumerated() {
          let x = firstX + step * CGFloat(i)
          let y = (size.height - 3) * (1 - CGFloat(isDown ? sample.incoming : sample.outgoing) / maxValue) + 1
          if fitSamples && i == samples.count - 1 {
            context.fill(Path(ellipseIn: CGRect(x: x - 4, y: max(0, min(size.height - 4, y - 2)), width: 4, height: 4)),
                         with: .color(color))
          }
          if i == 0 { path.move(to: CGPoint(x: x, y: y)) }
          else { path.addLine(to: CGPoint(x: x, y: y)) }
        }
        context.stroke(path, with: .color(color), style: .init(lineWidth: 1.4, lineCap: .round, lineJoin: .round))
        if let first = path.currentPoint {
          path.addLine(to: CGPoint(x: first.x, y: size.height))
          path.addLine(to: CGPoint(x: firstX, y: size.height))
          path.closeSubpath()
          context.fill(path, with: .color(color.opacity(0.075)))
        }
      }
    }.background(Color.primary.opacity(0.025)).cornerRadius(6).accessibilityHidden(true)
  }
}

@available(macOS 12, *)
struct MacTrafficLine: View {
  let value: MacSnapshot
  var body: some View {
    HStack(spacing: 10) {
      VStack(alignment: .leading, spacing: 6) {
        Label(value.traffic?.rate(true) ?? "采样中", systemImage: "arrow.down").foregroundColor(LauncherStyle.accent)
        Label(value.traffic?.rate(false) ?? "采样中", systemImage: "arrow.up").foregroundColor(.blue)
      }.font(.system(size: 12.5, weight: .semibold, design: .rounded)).monospacedDigit()
        .frame(minWidth: 96, alignment: .leading)
      MacTrafficChart(samples: value.history).frame(height: 39)
    }.help("每秒采样一次，显示最近 60 次物理网络接口流量")
  }
}

@available(macOS 12, *)
struct MacPerformancePanel: View {
  @ObservedObject var monitor: MacPerformance
  var compact = true
  var open: (MacTool) -> Void
  @State private var quit: MacAppUsage?
  @State private var query = ""
  @State private var expanded: pid_t?
  private var value: MacSnapshot { monitor.snapshot }

  var body: some View {
    GeometryReader { viewport in
      panel(width: viewport.size.width)
    }
  }

  private func panel(width: CGFloat) -> some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 12) {
        memory(width: width)
        sensors
        HStack(spacing: 14) {
          Button { open(.network) } label: { MacTrafficLine(value: value) }
            .buttonStyle(.plain).frame(maxWidth: .infinity)
          Divider().frame(height: 38)
          Button { open(.space) } label: { space }
            .buttonStyle(.plain).frame(maxWidth: .infinity)
        }
        if !compact, let mem = value.memory {
          MacCard {
            HStack {
              Readout(label: "压缩内存", value: MacUnits.size(mem.compressed, binary: true), symbol: "arrow.down.right.and.arrow.up.left")
              Readout(label: "固定内存", value: MacUnits.size(mem.wired, binary: true), symbol: "lock")
              Readout(label: "文件缓存", value: MacUnits.size(mem.cached, binary: true), symbol: "doc")
              Readout(label: "交换空间", value: mem.swap.map { MacUnits.size($0, binary: true) } ?? "—", symbol: "arrow.left.arrow.right")
            }
            Text("占用按活跃、固定和压缩页合计。释放会短时申请并归还内存，系统决定回收范围。压力升高会自动停止，不会退出其他应用。")
              .font(.caption).foregroundColor(.secondary).fixedSize(horizontal: false, vertical: true)
          }
        }
        Divider()
        processes
      }.padding(.horizontal, compact ? 16 : 22).padding(.vertical, compact ? 13 : 18)
    }.disabled(quit != nil)
      .overlay(alignment: .bottom) { MacNotice(text: monitor.message) }
      .overlay {
        if let app = quit {
          MacDecision(title: "退出“" + app.name + "”？", detail: "会向这个应用请求正常退出。请先保存工作，应用也可能要求你确认。", confirm: "请求退出", danger: true,
            cancel: { quit = nil }, perform: {
              quit = nil
              monitor.notify(app.requestQuit() ? "已请求退出，等待应用响应" : "应用已退出或无法操作，请刷新后重试")
            })
        }
      }
  }

  private func memory(width: CGFloat) -> some View {
    let capacity = value.memory.map {
      MacUnits.size($0.ram.used, binary: true) + " / " + MacUnits.size($0.ram.total, binary: true)
    }
    return VStack(alignment: .leading, spacing: 9) {
      HStack(spacing: 8) {
        VStack(alignment: .leading, spacing: 4) {
          HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text("内存").font(.system(size: 13, weight: .semibold))
            Text(MacUnits.percent(value.memory?.ram.percent)).font(.system(size: 21, weight: .bold, design: .rounded))
            if let capacity, !compact || width >= 460 {
              Text(capacity)
                .font(.system(size: 11.5)).lineLimit(1).minimumScaleFactor(0.75).foregroundColor(.secondary)
            }
          }.monospacedDigit().lineLimit(1).minimumScaleFactor(0.8)
          Text("内存压力 " + (value.memory?.state ?? "采样中")).font(.system(size: 11.5))
            .foregroundColor(value.memory?.pressure == 1 ? LauncherStyle.accent : .secondary)
            .lineLimit(1).minimumScaleFactor(0.8)
        }.help(capacity ?? "内存采样中")
        Spacer(minLength: 0)
        let remaining = max(0, Int(ceil(monitor.readyAt.timeIntervalSinceNow)))
        Button { monitor.releaseMemory() } label: {
          Label(monitor.releasing ? "释放中…" : remaining > 0 ? "\(remaining) 秒" : "释放内存", systemImage: "sparkles")
        }.buttonStyle(LauncherButtonStyle(primary: true)).fixedSize().disabled(monitor.releasing || remaining > 0)
          .help("短时申请并归还内存，促使系统回收可释放缓存。不会关闭应用。")
        if compact {
          Button { open(.clean) } label: {
            Label("清理垃圾", systemImage: "trash")
          }.buttonStyle(LauncherButtonStyle()).fixedSize()
            .help("扫描所选范围，确认后才会移到废纸篓")
        }
      }
      MacTrack(percent: value.memory?.ram.percent, color: (value.memory?.pressure ?? 1) > 1 ? .orange : LauncherStyle.accent)
    }
  }

  private var sensors: some View {
    let sensor = value.sensors
    let fan = sensor.fanless ? "无风扇" : sensor.fans.max().map { "\($0) rpm" } ?? "未提供"
    return Button { open(.hardware) } label: {
      HStack(spacing: 5) {
        Readout(label: "CPU", value: MacUnits.percent(value.cpu), symbol: "cpu")
        Readout(label: "GPU", value: MacUnits.percent(value.gpu), symbol: "square.stack.3d.up")
        Readout(label: "CPU 温度", value: sensor.cpu.map { "\(Int($0.rounded()))°C" } ?? "未提供", symbol: "thermometer")
        Readout(label: "风扇", value: fan, symbol: "wind", detail: sensor.fans.isEmpty ? fan :
          "各风扇转速 " + sensor.fans.map(String.init).joined(separator: " / ") + " rpm")
      }.padding(10).background(Color.primary.opacity(0.043), in: RoundedRectangle(cornerRadius: 11))
    }.buttonStyle(.plain)
  }

  private var space: some View {
    VStack(alignment: .leading, spacing: 5) {
      HStack {
        Text("磁盘").foregroundColor(.secondary)
        Spacer(minLength: 3)
        Text("已用 " + MacUnits.diskPercent(value.disk?.percent)).monospacedDigit()
      }.font(.system(size: 11.5))
      MacTrack(percent: value.disk?.percent, color: .blue)
      Text("可用 " + (value.disk?.freeLabel ?? "—")).font(.system(size: 12, weight: .medium)).monospacedDigit()
    }.help(value.disk?.availability ?? "磁盘空间")
  }

  @ViewBuilder private var processes: some View {
    HStack {
      Text("内存占用排名").font(.system(size: 13, weight: .semibold))
      Spacer()
      if compact {
        Button("查看全部") { open(.monitor) }.buttonStyle(.plain).foregroundColor(LauncherStyle.accent)
      } else {
        MacFilter(prompt: "搜索应用或进程", text: $query).frame(maxWidth: 220)
      }
    }
    let subset = query.isEmpty ? value.apps : value.apps.filter { $0.name.localizedCaseInsensitiveContains(query) ||
      $0.children.contains { $0.name.localizedCaseInsensitiveContains(query) } }
    if subset.isEmpty {
      Text(value.processesRead ? "没有符合条件的可读进程" : "正在读取当前用户的进程…").foregroundColor(.secondary)
    } else {
      LazyVStack(spacing: 1) {
        ForEach(subset.prefix(compact ? 6 : subset.count)) { item in
          MacUsageRow(item: item, expanded: expanded == item.id, toggle: {
            expanded = expanded == item.id ? nil : item.id
          }, quit: { quit = item })
        }
      }
      if !compact {
        Text("按当前用户的进程内存足迹汇总。可识别的子进程计入所属应用，系统共享内存的统计口径可能不同。")
          .font(.caption).foregroundColor(.secondary)
      }
    }
  }
}

@available(macOS 12, *)
private struct MacUsageRow: View {
  let item: MacAppUsage
  let expanded: Bool
  let toggle: () -> Void
  let quit: () -> Void
  @State private var artwork: NSImage?
  var body: some View {
    VStack(spacing: 2) {
      HStack(spacing: 8) {
        Button(action: toggle) {
          HStack(spacing: 7) {
            if let artwork {
              Image(nsImage: artwork).resizable().frame(width: 19, height: 19)
            } else {
              Image(systemName: item.app == nil ? "terminal" : "app.fill").frame(width: 19).foregroundColor(.secondary)
            }
            Text(verbatim: item.name).lineLimit(1).truncationMode(.middle)
            if !item.children.isEmpty {
              Text("\(item.children.count + 1)").foregroundColor(.secondary).font(.caption)
              Image(systemName: expanded ? "chevron.down" : "chevron.right").font(.system(size: 9)).foregroundColor(.secondary)
            }
            Spacer(minLength: 0)
            Text(MacUnits.size(item.bytes, binary: true)).monospacedDigit().font(.system(size: 12, weight: .medium))
          }.contentShape(Rectangle())
        }.buttonStyle(.plain).help("PID \(item.id) · 点击展开进程明细")
        if item.app?.canQuit == true {
          Button(action: quit) { Image(systemName: "stop.circle").frame(width: 22, height: 24).foregroundColor(.secondary) }
            .buttonStyle(.plain).help("请求退出" + item.name).accessibilityLabel("请求退出" + item.name)
        } else { Color.clear.frame(width: 22, height: 24) }
      }.font(.system(size: 12.5)).frame(height: 29)
      if expanded {
        ForEach([item.process] + item.children) { process in
          HStack {
            Text(verbatim: "\(process.name) · \(process.id)").lineLimit(1).truncationMode(.middle)
            Spacer()
            Text(MacUnits.size(process.bytes, binary: true))
          }.font(.caption).foregroundColor(.secondary).padding(.leading, 26).padding(.trailing, 30)
        }
      }
    }.task(id: item.app?.path) {
      artwork = item.app?.path.map { NSWorkspace.shared.icon(forFile: $0.path) }
    }
  }
}

