import SwiftUI

@available(macOS 12, *)
struct MacNetworkView: View {
  @ObservedObject var monitor: MacPerformance
  @ObservedObject private var details: MacLiveDetails
  var preview = false
  @State private var quality: MacQuality?
  @State private var issue = ""
  @State private var action: Task<Void, Never>?
  @State private var ticket = UUID()
  @State private var confirm = false

  init(monitor: MacPerformance, preview: Bool = false) {
    self.monitor = monitor
    self.details = monitor.details
    self.preview = preview
  }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 14) {
        MacCard {
          Label("实时网速", systemImage: "waveform.path.ecg").font(.headline)
          MacTrafficLine(value: monitor.snapshot)
          Text("显示最近一分钟内的采样。上行为蓝色，下行为绿色。").font(.caption).foregroundColor(.secondary)
        }
        if !preview {
          MacCard {
            HStack {
              Label("网络质量", systemImage: "speedometer").font(.headline)
              Spacer()
              if action != nil {
                Button("取消测速") { cancel() }
              } else {
                Button("开始测速") { confirm = true }.disabled(action != nil)
              }
            }
            if let quality {
              MacInfoLine("下载 / 上传", String(format: "%.1f / %.1f Mbps", quality.down, quality.up))
              MacInfoLine("空闲延迟", quality.latency.map { String(format: "%.1f ms", $0) })
              MacInfoLine("负载响应", quality.responsiveness.map { String(format: "%.0f 次/分", $0) })
            } else if action != nil {
              ProgressView("正在测速…").controlSize(.small)
            } else {
              Text("使用 macOS 网络质量工具测量上传、下载和负载下的响应能力。")
                .font(.callout).foregroundColor(.secondary)
            }
          }
        }
        MacCard {
          Label("进程流量", systemImage: "arrow.up.arrow.down").font(.headline)
          switch details.traffic {
          case .waiting:
            ProgressView("采样中…").controlSize(.small)
          case .unavailable:
            Text("暂时无法读取进程流量，将自动重试").foregroundStyle(.secondary)
          case .rows(let traffic):
            if traffic.isEmpty {
              Text("本次采样未发现有外部流量的进程").foregroundColor(.secondary)
            } else {
              HStack {
                Text("进程 · PID")
                Spacer()
                Text("下载").frame(width: 88, alignment: .trailing)
                Text("上传").frame(width: 88, alignment: .trailing)
              }.font(.caption).foregroundColor(.secondary)
              ForEach(traffic.prefix(preview ? 7 : 100)) { row in
                HStack {
                  Text(verbatim: row.id).lineLimit(1).truncationMode(.middle)
                  Spacer()
                  Text(row.traffic.rate(true)).frame(width: 88, alignment: .trailing)
                  Text(row.traffic.rate(false)).frame(width: 88, alignment: .trailing)
                }.font(.system(size: 12)).monospacedDigit()
              }
            }
          }
          Text("按 1 秒采样区间排序，仅统计可读进程的外部流量。").foregroundColor(.secondary).font(.caption)
        }
      }.buttonStyle(LauncherButtonStyle(primary: true)).padding(16)
    }.disabled(confirm)
      .overlay(alignment: .bottom) {
        MacNotice(text: issue).task(id: issue) {
          guard !issue.isEmpty else { return }
          try? await Task.sleep(nanoseconds: 5_000_000_000)
          if !Task.isCancelled { issue = "" }
        }
      }
      .overlay {
        if confirm {
          MacDecision(title: "开始网络测速？", detail: "将连接 Apple 的测试服务并产生较大上下行流量。使用手机热点或按量计费网络时请谨慎。",
            confirm: "开始测速", cancel: { confirm = false }, perform: { confirm = false; measureQuality() })
        }
      }
      .onDisappear { cancel() }
  }

  private func cancel() {
    ticket = UUID()
    action?.cancel()
    action = nil
  }

  private func measureQuality() {
    guard action == nil else { return }
    let check = UUID()
    ticket = check
    issue = ""
    quality = nil
    action = Task {
      defer { if ticket == check { action = nil } }
      do {
        let response = try await MacSystemQuery.quality.run()
        guard ticket == check else { return }
        quality = try MacQuality.decode(response)
      } catch {
        guard ticket == check, !Task.isCancelled else { return }
        issue = "网络测速未完成，请检查连接后重试"
      }
    }
  }
}

