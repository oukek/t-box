import SwiftUI

@available(macOS 12, *)
struct MacProtectionView: View {
  @ObservedObject var model: MacProtection
  @State private var configuring = false
  @State private var showRules = false
  @State private var filter: MacPrivacyKind?
  @State private var quit: MacPrivacyEvent?
  var body: some View {
    VStack(alignment: .leading, spacing: 13) {
      HStack {
        Label(model.enabled.isEmpty ? "提醒已关闭" : "已开启 \(model.enabled.count) 类提醒", systemImage: "bell")
        Spacer()
        Button("静音规则 · \(model.muted.count)") { showRules = true }
        Button("设置提醒") { configuring = true }.buttonStyle(LauncherButtonStyle(primary: true))
      }
      if !model.missing.isEmpty {
        MacCard {
          HStack {
            Text("系统暂未提供" + model.missing.map(\.title).sorted().joined(separator: "、") + "的状态")
              .foregroundColor(.secondary).fixedSize(horizontal: false, vertical: true)
            Spacer()
            Button("重新检查") { model.recheck() }
          }
        }
      }
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 5) {
          MacPill(name: "全部", selected: filter == nil) { filter = nil }
          ForEach(MacPrivacyKind.allCases) { kind in
            MacPill(name: kind.title, selected: filter == kind) { filter = kind }
          }
        }
      }
      let events = model.events.filter { filter == nil || $0.kind == filter }
      if events.isEmpty {
        MacBlank(image: "hand.raised", title: "还没有访问记录",
          detail: "可按设备和操作开启提醒。系统信号可能延迟或缺失，实际权限由 macOS 管理。")
          .frame(maxHeight: .infinity)
      } else {
        ScrollView {
          LazyVStack(spacing: 0) {
            ForEach(events) { event in
              eventRow(event)
              Divider()
            }
          }
        }
      }
      Divider()
      HStack {
        Text("仅在内存保留最近 100 条记录，退出或切换账号后清除。").foregroundColor(.secondary).font(.caption)
        Spacer()
        Button("清空记录") { model.clear() }.disabled(model.events.isEmpty)
      }
    }.buttonStyle(LauncherButtonStyle()).padding(18)
      .sheet(isPresented: $configuring) {
        MacProtectionSettings(model: model, dismiss: { configuring = false })
      }
      .sheet(isPresented: $showRules) {
        MacMutedRules(model: model, dismiss: { showRules = false })
      }
      .disabled(quit != nil).overlay {
        if let event = quit, let app = event.source {
          MacDecision(title: "请求退出“\(event.name)”？", detail: "请先保存工作。应用可以拒绝退出，已完成的操作不会撤回。",
            confirm: "请求退出", danger: true, cancel: { quit = nil }, perform: {
              quit = nil
              model.mark(event.id, app.requestQuit() ? "已请求退出" : "应用已退出或不可用")
            })
        }
      }
  }

  private func eventRow(_ event: MacPrivacyEvent) -> some View {
    HStack(spacing: 9) {
      Image(systemName: event.kind.symbol).foregroundColor(LauncherStyle.accent).frame(width: 24)
      VStack(alignment: .leading, spacing: 4) {
        HStack {
          Text(verbatim: event.name).fontWeight(.medium).lineLimit(1).truncationMode(.middle)
          if !event.decision.isEmpty { Text(event.decision).foregroundColor(.secondary).font(.caption) }
        }
        HStack(spacing: 6) {
          Text(event.date, style: .time)
          Text(event.title)
        }.font(.caption).foregroundColor(.secondary)
      }
      Spacer()
      if let rule = event.rule {
        Button(model.muted.contains(rule) ? "取消静音" : "静音此类") {
          if model.muted.contains(rule) { model.restore(rule) } else { model.silence(event) }
        }
      }
      if event.source?.app?.canQuit == true && event.kind == .microphone {
        Button("退出应用") { quit = event }
      }
      Button("查看权限") { MacSettings.open(event.kind.pane, reviewing: true); model.mark(event.id, "已查看权限") }
    }.padding(.vertical, 10)
  }
}

@available(macOS 12, *)
private struct MacProtectionSettings: View {
  @ObservedObject var model: MacProtection
  let dismiss: () -> Void
  @State private var enabled = Set<MacPrivacyKind>()
  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      Text("隐私提醒").font(.headline)
      ScrollView {
        VStack(alignment: .leading, spacing: 14) {
          ForEach(MacPrivacyKind.allCases) { kind in
            HStack(alignment: .center, spacing: 10) {
              MacChoice(label: kind.title, on: enabled.contains(kind)) {
                if !enabled.insert(kind).inserted { enabled.remove(kind) }
              }.disabled(!kind.supported)
              VStack(alignment: .leading, spacing: 4) {
                Text(kind.title).fontWeight(.medium)
                Text(kind.detail).font(.callout).foregroundColor(.secondary).fixedSize(horizontal: false, vertical: true)
              }
              Spacer(minLength: 8)
              Button("系统权限") { MacSettings.open(kind.pane, reviewing: true) }
            }
          }
          Divider()
          Text("设备提醒只读取使用状态。勾选截图、录屏或自动化后，方舟会在本机读取对应的实时系统日志信号，不保存原文。提醒无法拦截访问，关闭后停止检查。")
            .font(.callout).foregroundColor(.secondary).lineSpacing(3).fixedSize(horizontal: false, vertical: true)
        }.padding(2)
      }.frame(maxHeight: 358)
      HStack {
        Button("全部关闭") { enabled = [] }
        Spacer()
        Button("取消", action: dismiss).keyboardShortcut(.cancelAction)
        Button("保存") { model.save(enabled); dismiss() }.buttonStyle(LauncherButtonStyle(primary: true))
      }
    }.padding(20).frame(width: 475).buttonStyle(LauncherButtonStyle())
      .onAppear { enabled = model.enabled }
  }
}

@available(macOS 12, *)
private struct MacMutedRules: View {
  @ObservedObject var model: MacProtection
  let dismiss: () -> Void
  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text("静音规则").font(.headline)
      Text("只关闭指定应用的这类提醒，不会授予系统权限。").foregroundColor(.secondary)
      if model.muted.isEmpty {
        MacBlank(image: "bell", title: "没有静音规则", detail: "在访问记录中可以选择应用和类型。")
      } else {
        ScrollView {
          ForEach(model.muted.sorted(), id: \.self) { rule in
            if let i = rule.firstIndex(of: ":"), let kind = MacPrivacyKind(rawValue: String(rule[..<i])) {
              HStack {
                VStack(alignment: .leading) {
                  Text(kind.title).fontWeight(.medium)
                  Text(verbatim: String(rule[rule.index(after: i)...])).lineLimit(1).truncationMode(.middle).foregroundColor(.secondary)
                }
                Spacer()
                Button("移除") { model.restore(rule) }
              }.padding(.vertical, 5)
            }
          }
        }.frame(maxHeight: 300)
      }
      HStack { Spacer(); Button("关闭", action: dismiss).keyboardShortcut(.cancelAction) }
    }.padding(20).frame(width: 450).buttonStyle(LauncherButtonStyle())
  }
}

