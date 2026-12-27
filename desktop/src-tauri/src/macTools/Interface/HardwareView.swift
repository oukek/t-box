import SwiftUI

@available(macOS 12, *)
struct MacInfoLine: View {
  let key: String
  let value: String
  init(_ key: String, _ value: String?) { self.key = key; self.value = value ?? "未提供" }
  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 10) {
      Text(verbatim: key).foregroundColor(.secondary)
      Spacer(minLength: 4)
      Text(verbatim: value).fontWeight(.medium).multilineTextAlignment(.trailing)
    }.font(.system(size: 12.5)).monospacedDigit()
  }
}

@available(macOS 12, *)
struct MacDiskStatus: View {
  @ObservedObject var monitor: MacPerformance
  var body: some View {
    let disk = monitor.snapshot.disk
    VStack(alignment: .leading, spacing: 5) {
      HStack(spacing: 8) {
        Text("启动磁盘").foregroundStyle(.secondary)
        Text("已用 " + (disk.map { MacUnits.diskSize($0.used) + " / " + MacUnits.size($0.total) } ?? "—"))
        Text("可用 " + (disk?.freeLabel ?? "—")).fontWeight(.semibold)
      }.font(.system(size: 12)).monospacedDigit().lineLimit(1).minimumScaleFactor(0.8)
      MacTrack(percent: disk?.percent)
    }.frame(maxWidth: 370).help(disk?.availability ?? "启动磁盘")
  }
}

@available(macOS 12, *)
struct MacToolPreview: View {
  let tool: MacTool
  @ObservedObject var monitor: MacPerformance
  let open: (MacTool) -> Void
  var body: some View {
    switch tool {
    case .monitor: MacPerformancePanel(monitor: monitor, open: open)
    case .hardware: MacHardwareView(monitor: monitor)
    case .network: MacNetworkView(monitor: monitor, preview: true)
    case .space:
      VStack(alignment: .leading, spacing: 14) {
        Label("本机磁盘", systemImage: "internaldrive").font(.headline)
        if let disk = monitor.snapshot.disk {
          Text("可用 " + disk.freeLabel).font(.system(size: 26, weight: .semibold, design: .rounded))
            .monospacedDigit().help(disk.availability)
          MacTrack(percent: disk.percent)
          MacInfoLine("已用 " + MacUnits.diskSize(disk.used), "共 " + MacUnits.size(disk.total))
        }
        Divider()
        ForEach([MacTool.space, .large, .duplicates, .photos, .clean]) { entry in
          Button { open(entry) } label: {
            HStack {
              Label(entry.info.title, systemImage: entry.info.icon)
              Spacer()
              Image(systemName: "chevron.right").foregroundColor(.secondary)
            }.frame(height: 26).contentShape(Rectangle())
          }.buttonStyle(.plain)
        }
      }.padding(18)
    default: EmptyView()
    }
  }
}

@available(macOS 12, *)
struct MacHardwareView: View {
  @ObservedObject var monitor: MacPerformance
  @ObservedObject private var details: MacLiveDetails
  @State private var video = [MacHardware.GPU]()
  @State private var cores: String?
  @State private var screens: [String] = []
  @State private var brand = ""
  @State private var machine = ""
  private var sample: MacSnapshot { monitor.snapshot }
  init(monitor: MacPerformance) {
    self.monitor = monitor
    self.details = monitor.details
  }

  var body: some View {
    let volumes = details.hardware?.volumes ?? []
    ScrollView {
      VStack(alignment: .leading, spacing: 12) {
        MacCard {
          HStack {
            Label(machine.isEmpty ? "本机硬件" : machine, systemImage: "desktopcomputer").font(.headline)
            Spacer()
            Button("刷新") { update(); monitor.sample(force: true) }.buttonStyle(LauncherButtonStyle())
          }
          MacInfoLine("处理器", brand)
          MacInfoLine("物理核心", cores)
          MacInfoLine("逻辑核心", "\(ProcessInfo.processInfo.processorCount) 核")
          MacInfoLine("物理内存", MacUnits.size(Int64(ProcessInfo.processInfo.physicalMemory), binary: true))
          if video.isEmpty { MacInfoLine("图形处理器", nil) }
          ForEach(video.indices, id: \.self) { index in
            let gpu = video[index]
            MacInfoLine("图形处理器", gpu.model + (gpu.cores.map { " · \($0) 核" } ?? ""))
            MacInfoLine("显存", gpu.memory)
          }
          MacInfoLine("CPU 温度", sample.sensors.cpu.map { String(format: "%.1f °C", $0) })
          if sample.sensors.fans.isEmpty {
            MacInfoLine("风扇", sample.sensors.fanless ? "无风扇" : nil)
          }
          ForEach(sample.sensors.fans.indices, id: \.self) { i in
            MacInfoLine("风扇 \(i + 1)", "\(sample.sensors.fans[i]) rpm")
          }
          Text("温度取可读 CPU 传感器的均值。0 rpm 表示停转，未提供表示当前设备或系统没有返回读数。")
            .font(.caption).foregroundColor(.secondary).fixedSize(horizontal: false, vertical: true)
        }
        if let battery = details.hardware?.battery {
          MacCard {
            Label("电池", systemImage: "battery.75").font(.headline)
            MacInfoLine("电源", battery.charged ? "充电中" : battery.connected ? "外接电源" : "使用电池")
            MacInfoLine("当前电量", battery.current.map { "\($0)%" })
            MacInfoLine("循环次数", battery.cycles.map { "\($0) 次" })
            MacInfoLine("估算健康度", battery.health)
            if let full = battery.full, let design = battery.design {
              MacInfoLine("满充 / 设计容量", "\(full) / \(design) mAh")
              Text("健康度按满充容量与设计容量估算，与系统校准结果可能不同。").font(.caption).foregroundColor(.secondary)
            }
          }
        }
        MacCard {
          Label("显示器与存储", systemImage: "display").font(.headline)
          ForEach(screens.indices, id: \.self) { i in MacInfoLine("显示器 \(i + 1)", screens[i]) }
          ForEach(volumes.indices, id: \.self) { index in
            let volume = volumes[index]
            MacInfoLine(volume.0, "可用 " + volume.1.freeLabel + " / " + MacUnits.size(volume.1.total))
              .help(volume.1.availability)
          }
        }
      }.padding(16)
    }
      .onAppear { update() }
      .onReceive(NotificationCenter.default.publisher(for: NSApplication.didChangeScreenParametersNotification)) { _ in update() }
  }

  private func update() {
    machine = MacHardware.string("hw.model") ?? "Mac"
    brand = MacHardware.string("machdep.cpu.brand_string") ?? "未提供"
    screens = NSScreen.screens.map { screen in
      let size = screen.convertRectToBacking(screen.frame).size
      return "\(screen.localizedName) · \(Int(size.width)) × \(Int(size.height))"
    }
    cores = MacHardware.cpuDetails()
    video = MacHardware.video()
  }
}

