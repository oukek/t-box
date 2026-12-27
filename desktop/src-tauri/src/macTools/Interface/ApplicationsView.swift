import SwiftUI

@available(macOS 12, *)
struct MacApplicationsView: View {
  @ObservedObject var review: MacReviewSession
  let settings: () -> Void
  @State private var apps = [MacInstalledApp]()
  @State private var checked = Set<String>()
  @State private var query = ""
  @State private var sort = Sort.name
  @State private var refresh = UUID()
  @State private var busy = false
  @State private var issue = ""
  @State private var access = MacFileAccessIssues()
  @State private var accessDetails = false
  private enum Sort: String, CaseIterable {
    case name = "名称", size = "大小", last = "上次打开", rarely = "90 天未用"
  }
  private var visible: [MacInstalledApp] {
    let list = apps.filter { query.isEmpty || $0.name.localizedCaseInsensitiveContains(query) || $0.bundle.localizedCaseInsensitiveContains(query) }
    switch sort {
    case .name: return list
    case .size: return list.sorted { ($0.bytes ?? 0) > ($1.bytes ?? 0) }
    case .last: return list.sorted { ($0.lastUsed ?? .distantPast) > ($1.lastUsed ?? .distantPast) }
    case .rarely: return list.filter { if let last = $0.lastUsed { return last.timeIntervalSinceNow < -90 * 86400 }; return false }
    }
  }

  var body: some View {
    if review.request != nil {
      MacReviewView(tool: .applications, model: review)
    } else {
      VStack(alignment: .leading, spacing: 13) {
        HStack {
          MacFilter(prompt: "应用名称或标识", text: $query)
          Button("刷新") { refresh = UUID() }
          Button("残留提醒", action: settings)
        }
        HStack {
          ForEach(Sort.allCases, id: \.rawValue) { key in
            MacPill(name: key.rawValue, selected: sort == key) { sort = key }
          }
        }
        if !busy && access.count > 0 {
          HStack {
            Label("\(access.count) 项访问受限", systemImage: "lock").foregroundStyle(.secondary)
            Button("查看原因") { accessDetails = true }
          }
        }
        if busy {
          Spacer()
          HStack { Spacer(); ProgressView("读取第三方应用…").controlSize(.small); Spacer() }
          Spacer()
        } else if visible.isEmpty {
          MacBlank(image: "square.grid.2x2", title: "没有匹配的第三方应用", detail: "仅列出“应用程序”目录中允许管理的应用。没有使用记录的应用不参与使用时间筛选。")
            .frame(maxHeight: .infinity)
        } else {
          ScrollView {
            LazyVStack(spacing: 0) {
              ForEach(visible) { app in
                MacInstalledRow(app: app, on: checked.contains(app.id)) {
                  if !checked.insert(app.id).inserted { checked.remove(app.id) }
                }
                Divider()
              }
            }
          }
        }
        HStack {
          Text("已选 \(checked.count) / \(apps.count) 个应用").foregroundColor(.secondary)
          Spacer()
          if !checked.isEmpty { Button("取消选择") { checked = [] } }
          Button("查看卸载项目") {
            let apps = apps.filter { checked.contains($0.id) }
            review.start(.applications(apps, residual: false))
          }.buttonStyle(LauncherButtonStyle(primary: true)).disabled(checked.isEmpty || busy)
        }
      }.padding(18).buttonStyle(LauncherButtonStyle())
        .sheet(isPresented: $accessDetails) {
          VStack(alignment: .leading, spacing: 13) {
            Text("应用目录访问受限").font(.headline)
            ScrollView {
              VStack(alignment: .leading, spacing: 8) {
                ForEach(access.details, id: \.self) { row in Text(verbatim: row) }
              }.frame(maxWidth: .infinity, alignment: .leading)
            }.frame(maxHeight: 240)
            HStack {
              ForEach(access.panes) { pane in
                Button(pane.title) { MacSettings.open(pane) { accessDetails = false; refresh = UUID() } }
              }
              Spacer()
              Button("关闭") { accessDetails = false }.keyboardShortcut(.cancelAction)
              Button("刷新") { accessDetails = false; refresh = UUID() }
            }
          }.padding(20).frame(width: 455).buttonStyle(LauncherButtonStyle())
        }
        .overlay(alignment: .bottom) { MacNotice(text: issue) }
        .onReceive(MacApplicationChanges.shared.changes) { refresh = UUID() }
        .task(id: refresh) { await load() }
    }
  }

  private func load() async {
    busy = apps.isEmpty
    issue = ""
    let scan = Task.detached(priority: .utility) {
      let job = MacScanJob()
      return (try MacUninstallRules().list(job: job), job.progress.access)
    }
    do {
      let result = try await withTaskCancellationHandler(operation: { try await scan.value }, onCancel: { scan.cancel() })
      guard !Task.isCancelled else { return }
      // Replacing an app at a selected path must not select the new package.
      let selected = Dictionary(uniqueKeysWithValues: apps.filter { checked.contains($0.id) }.map { ($0.id, $0.mark) })
      (apps, access) = result
      checked = Set(apps.filter { selected[$0.id] == $0.mark }.map(\.id))
    } catch {
      guard !Task.isCancelled else { return }
      issue = "无法读取应用清单，请检查权限后重试"
    }
    busy = false
  }
}

@available(macOS 12, *)
private struct MacInstalledRow: View {
  let app: MacInstalledApp
  let on: Bool
  let change: () -> Void
  @State private var icon: NSImage?
  var body: some View {
    HStack(spacing: 8) {
      MacChoice(label: app.name, on: on, toggle: change)
      if let icon { Image(nsImage: icon).resizable().frame(width: 32, height: 32) }
      Button(action: change) {
        VStack(alignment: .leading, spacing: 4) {
          Text(verbatim: app.name).fontWeight(.medium).lineLimit(1)
          Text(verbatim: [app.version, app.bundle].compactMap { $0 }.joined(separator: " · "))
            .foregroundColor(.secondary).lineLimit(1).truncationMode(.middle).font(.caption)
        }.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
      }.buttonStyle(.plain).help(app.url.path)
      VStack(alignment: .trailing, spacing: 4) {
        Text(app.bytes.map { MacUnits.size($0) } ?? "大小未知").monospacedDigit()
        Text(app.lastUsed.map { "上次打开 " + $0.formatted(date: .numeric, time: .omitted) } ?? "无打开记录")
          .font(.caption).foregroundColor(.secondary)
      }
      if let url = app.uninstaller {
        Button("定位卸载器") { NSWorkspace.shared.activateFileViewerSelecting([url]) }
      }
      Button { NSWorkspace.shared.activateFileViewerSelecting([app.url]) } label: {
        Image(systemName: "folder").frame(width: 25, height: 30)
      }.buttonStyle(.plain).help("在访达中显示")
    }.padding(.vertical, 8).padding(.horizontal, 5)
      .background(LauncherStyle.accent.opacity(on ? 0.07 : 0), in: RoundedRectangle(cornerRadius: 8))
      .task(id: app.id) { icon = NSWorkspace.shared.icon(forFile: app.id) }
  }
}

@available(macOS 12, *)
struct MacStartupView: View {
  @State private var rows: [MacStartupItem] = []
  @State private var filter = ""
  @State private var selected: MacStartupItem?
  @State private var reload = UUID()
  @State private var busy = false
  @State private var message = ""
  @State private var change: Task<Void, Never>?
  @State private var expanded = Set<String>()
  private var filtered: [MacStartupItem.Group] {
    MacStartupItem.groups(rows, matching: filter)
  }
  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      HStack {
        MacFilter(prompt: "筛选名称或类型", text: $filter)
        Button("刷新") { reload = UUID() }.disabled(busy)
        Button("系统登录项") { MacSettings.open(.login, reviewing: true) { reload = UUID() } }.buttonStyle(LauncherButtonStyle(primary: true))
      }
      Text("可调整当前用户的启动项，通常下次登录生效。共享服务、系统保护项和应用注册的登录项请在系统设置中管理。")
        .font(.callout).foregroundColor(.secondary).fixedSize(horizontal: false, vertical: true)
      if busy { ProgressView().controlSize(.small) }
      ScrollView {
        LazyVStack(spacing: 0) {
          if !busy && filtered.isEmpty {
            MacBlank(image: "power", title: "没有匹配的启动项", detail: "更多登录项可在系统设置中查看。")
          }
          ForEach(filtered) { group in
            if group.entries.count == 1, let row = group.entries.first {
              item(row)
            } else {
              Button {
                if !expanded.insert(group.id).inserted { expanded.remove(group.id) }
              } label: {
                HStack(spacing: 9) {
                  Image(systemName: expanded.contains(group.id) ? "chevron.down" : "chevron.right").frame(width: 16)
                  Text(verbatim: group.title).fontWeight(.medium).lineLimit(1).truncationMode(.middle)
                  Text("\(group.entries.count) 项").foregroundColor(.secondary)
                  Spacer()
                  Text(group.state).font(.callout).foregroundColor(.secondary)
                }.frame(height: 44).contentShape(Rectangle())
              }.buttonStyle(.plain)
              if expanded.contains(group.id) {
                ForEach(group.entries) { row in item(row).padding(.leading, 24) }
              }
            }
            Divider()
          }
        }
      }
    }.padding(18).buttonStyle(LauncherButtonStyle()).disabled(selected != nil)
      .overlay {
        if let item = selected {
          let action = item.enabled == true ? "停用" : "启用"
          MacDecision(title: action + "这个启动项？",
            detail: item.label + "\n只调整当前用户的自动启动策略，不会立即终止或启动进程。变更可能影响同步、备份或其他功能。",
            confirm: action, cancel: { selected = nil }, perform: { apply(item) })
        }
      }.overlay(alignment: .bottom) {
        MacNotice(text: message).task(id: message) {
          try? await Task.sleep(nanoseconds: 4_000_000_000)
          if !Task.isCancelled { message = "" }
        }
      }
      .task(id: reload) { await load() }
      .onDisappear { change?.cancel() }
  }

  private func item(_ row: MacStartupItem) -> some View {
    HStack(spacing: 10) {
      Image(systemName: row.userAgent ? "person" : "gearshape.2").foregroundColor(.secondary)
      VStack(alignment: .leading, spacing: 4) {
        Text(verbatim: row.label).lineLimit(1).truncationMode(.middle)
        Text(verbatim: [row.appTitle, row.scope].compactMap { $0 }.joined(separator: " · ")).font(.caption).foregroundColor(.secondary)
      }.help(row.url.path)
      Spacer()
      if row.userAgent, let enabled = row.enabled {
        Text(enabled ? "允许启动" : "已停用").foregroundColor(enabled ? LauncherStyle.accent : .secondary)
        Button(enabled ? "停用" : "启用") { selected = row }.disabled(busy)
      } else {
        Button("系统管理") { MacSettings.open(.login, reviewing: true) { reload = UUID() } }
      }
      Button { NSWorkspace.shared.activateFileViewerSelecting([row.url]) } label: {
        Image(systemName: "folder").frame(width: 26, height: 26)
      }.buttonStyle(.plain).help("在访达中显示")
    }.padding(.vertical, 9)
  }

  private func load() async {
    busy = true
    let settings = try? await MacSystemQuery.disabledAgents.run()
    guard !Task.isCancelled else { return }
    let scan = Task.detached(priority: .utility) {
      let overrides = settings.flatMap { try? MacStartupItem.overrides($0) }
      return try MacStartupItem.list(overrides: overrides)
    }
    let result = try? await withTaskCancellationHandler(operation: { try await scan.value }, onCancel: { scan.cancel() })
    if !Task.isCancelled {
      rows = result ?? []
      if result == nil || settings == nil { message = "无法读取全部策略，仍可前往系统设置查看" }
      busy = false
    }
  }

  private func apply(_ item: MacStartupItem) {
    selected = nil
    guard let enabled = item.enabled, !busy else { return }
    busy = true
    change = Task {
      do {
        try await item.change(to: !enabled)
        message = enabled ? "已停用，下次登录生效" : "已允许，下次登录生效"
      } catch {
        if !Task.isCancelled { message = "操作未能确认，请在系统设置中检查" }
      }
      if !Task.isCancelled { reload = UUID() }
    }
  }
}

