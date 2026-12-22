import SwiftUI

@available(macOS 12, *)
struct MacReviewView: View {
  let tool: MacTool
  @ObservedObject var model: MacReviewSession
  var library: (() -> Void)?
  var reminders: (() -> Void)?
  @State private var filter = ""
  @State private var group = ""
  @State private var page = 0
  private let perPage = 200

  private var heading: (String, String) {
    switch tool {
    case .space: return ("磁盘空间用在哪里？", "选择要分析的文件夹或磁盘，在分布图和列表之间切换，逐级查看占用。分析期间不会更改文件。")
    case .large: return ("找出超过 50 MB 的文件", "选择一个或多个文件夹，按文件类型筛选，再预览内容或前往访达。")
    case .duplicates: return ("查找内容一致的文件", "先按文件大小分组，再逐块核对内容。每组至少保留一份，文件名相同也可能内容不同。")
    case .photos: return ("比对相似画面", "选择文件夹或授权访问系统照片图库。仅使用本机缩略图，不下载云端原图。相似组中的每张照片都可以单独选择。")
    case .clean: return ("检查可清理项目", "将缓存、日志与需要保留的归档分开。扫描只读，核对选择后再移到废纸篓。")
    case .privacy: return ("选择要清除的浏览痕迹", "仅检查浏览历史、Cookie、会话和本地存储等路径，不读取内容。请先退出相关浏览器。")
    case .applications: return ("核对应用和关联文件", "默认保留个人资料及设置。请先退出相关软件。")
    default: return ("本机文件", "")
    }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      if let progress = model.progress { scanning(progress) }
      else if let report = model.report {
        toolbar(report)
        if !report.managed.isEmpty {
          Button("另有 \(report.managed.count) 个项目需在原应用或系统中查看") { model.sheet = .components }
            .buttonStyle(LauncherButtonStyle(primary: true))
        }
        if report.progress.incomplete { incomplete(report.progress) }
        if tool == .space && !report.disk.isEmpty {
          MacDiskBreakdown(model: model, rows: report.disk)
        } else if report.items.isEmpty {
          Spacer()
          MacBlank(image: report.progress.incomplete ? "exclamationmark.circle" : "checkmark.circle",
            title: report.progress.incomplete ? "仅检查了部分内容" : "当前范围没有可处理的项目",
            detail: report.progress.incomplete ? "已检查的内容中没有可列出的项目，请查看跳过原因或更换范围。" : "可以更换范围或稍后再检查。")
          Spacer()
        } else {
          controls(report)
          fileList(report)
          Divider()
          footer(report)
        }
      } else { introduction }
    }.padding(18)
      .sheet(item: $model.sheet) { item in MacReviewSheet(model: model, sheet: item, tool: tool) }
      .overlay(alignment: .bottom) { MacNotice(text: model.notice) }
      .onChange(of: filter) { _ in page = 0 }
      .onChange(of: group) { _ in page = 0 }
      .onChange(of: model.progress != nil) { active in
        if active { group = ""; filter = ""; page = 0 }
      }
  }

  private var introduction: some View {
    ScrollView {
      VStack(spacing: 14) {
        MacBlank(image: tool.info.icon, title: heading.0, detail: heading.1).padding(.top, 20)
        HStack(spacing: 10) {
          Button(tool == .clean || tool == .privacy ? "开始扫描" : "选择文件夹") { start() }
            .buttonStyle(LauncherButtonStyle(primary: true))
          if tool == .duplicates { Button("比较整个文件夹") { model.pick?(true) } }
          if tool == .photos, let library { Button("系统照片图库", action: library) }
          if tool == .clean { Button("扫描范围") { model.sheet = .preferences } }
          if tool == .privacy { Button("浏览器内管理") { model.sheet = .browserGuide } }
        }.buttonStyle(LauncherButtonStyle())
        if tool == .clean {
          MacCard {
            MacInfoLine("检查范围", MacCleanupArea.allCases.filter(model.areas.contains).map(\.rawValue).joined(separator: "、"))
            let recent = model.history
            let today = recent.filter { Calendar.current.isDateInToday($0.date) }
            MacInfoLine("今天移入废纸篓", MacUnits.size(today.reduce(0) { $0 + $1.bytes }))
            MacInfoLine("近 7 天移入废纸篓", "\(recent.reduce(0) { $0 + $1.count }) 项 · " + MacUnits.size(recent.reduce(0) { $0 + $1.bytes }))
            HStack {
              Button("查看废纸篓") { _ = NSWorkspace.shared.open(URL(fileURLWithPath: NSHomeDirectory() + "/.Trash")) }
              Spacer()
              if let reminders { Button("废纸篓提醒", action: reminders) }
            }.buttonStyle(LauncherButtonStyle())
          }.padding(.top, 18).frame(maxWidth: 480)
        }
        if tool == .space, let disk = MacCapacity.disk() {
          MacCard {
            MacInfoLine("启动磁盘", "已用 \(MacUnits.size(disk.used)) / \(MacUnits.size(disk.total))")
            MacTrack(percent: disk.percent)
            MacInfoLine("可用", MacUnits.size(disk.free))
          }.padding(.top, 16).frame(maxWidth: 480)
        }
        if [.space, .clean, .privacy].contains(tool) {
          MacCard {
            Label("需要检查受保护的目录？", systemImage: "lock.shield").font(.headline)
            Text("普通文件夹可以直接扫描。检查废纸篓或应用资料时，可能还需在系统设置中允许方舟访问。")
              .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            Button("完全磁盘访问权限") { MacSettings.open(.disk) }.buttonStyle(LauncherButtonStyle())
          }.padding(.top, 4).frame(maxWidth: 480)
        }
      }.frame(maxWidth: .infinity)
    }
  }

  private func start() {
    if tool == .clean { model.start(.cleanup(model.areas)) }
    else if tool == .privacy { model.start(.browsers) }
    else { model.pick?(false) }
  }

  private func scanning(_ progress: MacScanProgress) -> some View {
    VStack(spacing: 14) {
      Spacer()
      ProgressView().controlSize(.small)
      Text(progress.stage).font(.headline)
      if progress.total > 0 {
        MacTrack(percent: Double(progress.completed) * 100 / Double(progress.total)).frame(maxWidth: 290)
        Text("\(progress.completed) / \(progress.total)").monospacedDigit()
      }
      Text("已检查 \(progress.visits) 项，跳过 \(progress.skipped) 项").foregroundColor(.secondary)
      Button(model.stopping ? "正在停止…" : model.working ? "停止后续处理" : "取消扫描") { model.cancel() }
        .buttonStyle(LauncherButtonStyle()).disabled(model.stopping)
      Spacer()
    }.frame(maxWidth: .infinity)
  }

  private func toolbar(_ report: MacScanReport) -> some View {
    HStack(spacing: 10) {
      Button { if model.hasPrevious { model.goBack() } else { model.reset() } } label: {
        Image(systemName: "chevron.left").frame(width: 24, height: 28)
      }.buttonStyle(.plain).help("返回")
      VStack(alignment: .leading, spacing: 3) {
        Text(verbatim: model.request?.label ?? tool.info.title).fontWeight(.semibold)
          .lineLimit(1).truncationMode(.middle).help(model.request?.label ?? "")
        Text("已检查 \(report.progress.visits) 项 · \(String(format: "%.1f", model.elapsed)) 秒")
          .font(.caption).foregroundColor(.secondary)
      }
      Spacer()
      if tool == .clean { Button("扫描范围") { model.sheet = .preferences } }
      if tool == .privacy { Button("浏览器内管理") { model.sheet = .browserGuide } }
      if [.space, .large, .duplicates, .photos].contains(tool) { Button("更换目录") { model.pick?(model.comparingFolders) } }
      Button(model.returnedFromSettings ? "按原范围重新扫描" : "重新扫描") { model.rescan() }
        .buttonStyle(LauncherButtonStyle(primary: model.returnedFromSettings))
    }.buttonStyle(LauncherButtonStyle())
  }

  private func incomplete(_ value: MacScanProgress) -> some View {
    HStack(spacing: 8) {
      Image(systemName: value.access.count > 0 ? "lock.trianglebadge.exclamationmark" : "info.circle")
        .foregroundColor(value.access.count > 0 ? .orange : .secondary)
      Text(verbatim: value.summary).fixedSize(horizontal: false, vertical: true)
      Button("查看原因") { model.sheet = .issues(value) }.buttonStyle(.plain).foregroundColor(LauncherStyle.accent)
      Spacer()
      if let pane = value.access.primary {
        Button(pane.title) { MacSettings.open(pane, onReturn: model.permissionReturn()) }
          .buttonStyle(LauncherButtonStyle())
      }
    }.font(.callout).foregroundColor(.secondary)
  }

  private func controls(_ report: MacScanReport) -> some View {
    HStack {
      if !report.protectLast {
        ScrollView(.horizontal, showsIndicators: false) {
          HStack(spacing: 5) {
            MacPill(name: "全部", selected: group.isEmpty) { group = "" }
            ForEach(model.groups, id: \.self) { kind in
              MacPill(name: kind, selected: group == kind) { group = kind }
            }
          }
        }
      } else {
        Text("共 \(model.groups.count) 组 · 每组至少保留一份").font(.callout).foregroundColor(.secondary)
        Spacer()
      }
      MacFilter(prompt: "查找名称或路径", text: $filter).frame(maxWidth: 185)
    }
  }

  @ViewBuilder private func fileList(_ report: MacScanReport) -> some View {
    let rows = group.isEmpty && filter.isEmpty ? report.items : report.items.filter {
      (group.isEmpty || group == $0.group) && (filter.isEmpty || $0.id.localizedCaseInsensitiveContains(filter) ||
        $0.detail.localizedCaseInsensitiveContains(filter))
    }
    if rows.isEmpty {
      MacBlank(image: "magnifyingglass", title: "没有匹配的项目", detail: "试试其他关键词或分类。")
        .frame(maxHeight: .infinity)
    } else {
      let maxPage = (rows.count - 1) / perPage
      let visible = min(maxPage, page)
      let start = visible * perPage
      let chunk = rows[start..<min(start + perPage, rows.count)]
      ScrollView {
        LazyVStack(spacing: 0) {
          ForEach(Array(chunk.enumerated()), id: \.element.id) { i, item in
            if report.protectLast && (i == 0 || rows[start + i - 1].group != item.group) {
              Text(verbatim: item.group).font(.system(size: 12, weight: .semibold)).foregroundColor(LauncherStyle.accent)
                .frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 8)
            }
            MacReviewRow(item: item, tool: tool, on: model.selection.contains(item.id),
              toggle: { model.toggle(item) }, preview: { model.sheet = .preview(item) })
            Divider()
          }
        }
      }.id(visible)
      if maxPage > 0 {
        HStack(spacing: 10) {
          Text("共 \(rows.count) 项").foregroundColor(.secondary)
          Spacer()
          Button("上一页") { page = visible - 1 }.disabled(visible == 0)
          Text("\(visible + 1) / \(maxPage + 1)").monospacedDigit()
          Button("下一页") { page = visible + 1 }.disabled(visible == maxPage)
        }.buttonStyle(LauncherButtonStyle()).font(.callout)
      }
    }
  }

  private func footer(_ report: MacScanReport) -> some View {
    HStack(spacing: 8) {
      VStack(alignment: .leading, spacing: 3) {
        Text("已选 \(model.selection.count) 项 · " + MacUnits.size(model.selectedBytes)).fontWeight(.semibold)
        Text("全部 \(report.items.count) 项 · " + MacUnits.size(model.totalBytes)).font(.caption).foregroundColor(.secondary)
      }.lineLimit(1).minimumScaleFactor(0.8)
      Spacer()
      if !model.selection.isEmpty {
        Button("取消选择") { model.chooseSuggested(false) }
      } else if model.hasSuggestions && filter.isEmpty && group.isEmpty {
        Button(tool == .applications ? "只选程序" : "按建议勾选") { model.chooseSuggested(true) }
      }
      Button("核对并处理") { model.sheet = .confirm }
        .buttonStyle(LauncherButtonStyle(primary: true)).disabled(model.selection.isEmpty)
    }.buttonStyle(LauncherButtonStyle())
  }
}

@available(macOS 12, *)
private struct MacReviewRow: View {
  let item: MacItem
  let tool: MacTool
  let on: Bool
  let toggle: () -> Void
  let preview: () -> Void
  @State private var thumbnail: NSImage?
  private var canPreview: Bool { !item.mark.directory && [.large, .photos, .duplicates].contains(tool) }
  var body: some View {
    HStack(spacing: 8) {
      MacChoice(label: item.name, on: on, toggle: toggle)
      if tool == .photos {
        Button(action: preview) {
          Group {
            if let thumbnail { Image(nsImage: thumbnail).resizable().scaledToFit() }
            else { Image(systemName: "photo").foregroundColor(.secondary) }
          }.frame(width: 68, height: 54).cornerRadius(6)
        }.buttonStyle(.plain).task(id: item.id) {
          let bitmap = await Task.detached(priority: .utility) {
            item.unchanged ? MacImagePrint.thumbnail(item.url, edge: 150)?.image : nil
          }.value
          if !Task.isCancelled, let bitmap { thumbnail = NSImage(cgImage: bitmap, size: .zero) }
        }
      }
      Button(action: toggle) {
        VStack(alignment: .leading, spacing: 3) {
          HStack {
            Text(verbatim: item.name).fontWeight(.medium).lineLimit(1).truncationMode(.middle)
            if item.cautious { Image(systemName: "exclamationmark.triangle").font(.caption).foregroundColor(.orange) }
          }
          Text(verbatim: (item.id as NSString).abbreviatingWithTildeInPath).lineLimit(1).truncationMode(.middle)
            .font(.caption).foregroundColor(.secondary)
          if !item.detail.isEmpty {
            Text(verbatim: item.detail).lineLimit(1).font(.caption).foregroundColor(item.cautious ? .orange : .secondary)
          } else {
            Text(item.mark.date, style: .date).font(.caption).foregroundColor(.secondary)
          }
        }.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
      }.buttonStyle(.plain).help(item.id + " " + item.detail)
      Text(MacUnits.size(item.bytes)).font(.callout).monospacedDigit()
      if canPreview { Button(action: preview) { Image(systemName: "eye").frame(width: 24, height: 26) }.help("预览") }
      Button { NSWorkspace.shared.activateFileViewerSelecting([item.url]) } label: {
        Image(systemName: "folder").frame(width: 24, height: 26)
      }.help("在访达中显示")
    }.buttonStyle(.plain).padding(.vertical, 8).padding(.horizontal, 5)
      .background(LauncherStyle.accent.opacity(on ? 0.06 : 0), in: RoundedRectangle(cornerRadius: 7))
  }
}

