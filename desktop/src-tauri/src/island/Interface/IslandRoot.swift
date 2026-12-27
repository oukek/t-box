import SwiftUI

@available(macOS 12, *)
struct IslandRoot: View {
  @ObservedObject var model: IslandModel
  let page: IslandPage
  let cameraHeight: CGFloat

  var body: some View {
    ZStack(alignment: .bottom) {
      content.frame(maxWidth: .infinity, maxHeight: .infinity)
      if !model.notice.isEmpty {
        Text(verbatim: model.notice).font(.system(size: 12, weight: .medium)).multilineTextAlignment(.center)
          .padding(.horizontal, 14).padding(.vertical, 8).background(.black.opacity(0.94))
          .clipShape(Capsule()).overlay(Capsule().stroke(IslandColor.line)).padding(.bottom, 9)
          .allowsHitTesting(false).transition(.opacity)
      }
    }.padding(.top, cameraHeight)
      .foregroundColor(.white).accentColor(IslandColor.mint).buttonStyle(.plain)
      .simultaneousGesture(DragGesture(minimumDistance: 15).onEnded { gesture in
        // Restrict the gesture to the header to preserve text selection, slider and file drags.
        guard model.page == page, page.pinned, page != .edit, gesture.startLocation.y <= cameraHeight + 40,
          gesture.translation.height < -26, abs(gesture.translation.width) < -gesture.translation.height else { return }
        model.move(.rest)
      })
      .padding(.horizontal, IslandPage.shoulder)
      .font(.system(size: 13)).background(
        LinearGradient(colors: [.black, Color(red: 0.039, green: 0.041, blue: 0.051), Color(red: 0.054, green: 0.059, blue: 0.071)],
                       startPoint: .top, endPoint: .bottom))
  }

  @ViewBuilder private var content: some View {
    switch page {
    case .home: IslandDashboard(model: model)
    case .glance: IslandGlance(model: model, music: model.music, live: model.activities, monitor: model.monitor)
    case .drop: IslandDropView(model: model)
    case .edit: IslandCustomization(model: model, editor: model.editor)
    case .alert:
      if let item = model.tappedAlert { IslandAlertView(model: model, item: item) }
    case .detail(let key): IslandDetail(model: model, key: key).id(key)
    case .rest: EmptyView()
    }
  }
}

@available(macOS 12, *)
struct IslandDashboard: View {
  @ObservedObject var model: IslandModel
  var body: some View {
    VStack(spacing: 0) {
      IslandBoard(model: model).padding(.vertical, 13)
      Rectangle().fill(IslandColor.line).frame(height: 1).padding(.horizontal, 20)
      IslandDock(model: model, files: model.files, activity: model.activities)
        .frame(height: 50).padding(.horizontal, 15)
    }.padding(.top, 4).padding(.bottom, 1)
  }
}

@available(macOS 12, *)
private struct IslandDock: View {
  let model: IslandModel
  @ObservedObject var files: IslandFiles
  @ObservedObject var activity: IslandActivities
  var body: some View {
    HStack(spacing: 7) {
      ForEach(model.preferences.shortcuts, id: \.self) { id in
        if let item = model.shortcutCatalog.first(where: { $0.id == id }) {
          if id == "focus" { Spacer(minLength: 0) }
          Button { model.activate(id) } label: {
            HStack(spacing: 6) {
              Image(systemName: item.icon).font(.system(size: 14))
              if id == "focus", let focus = activity.focus {
                IslandCountdown(activity: focus).monospacedDigit()
              } else { Text(item.title).lineLimit(1).minimumScaleFactor(0.8) }
              if id == "tray", !files.items.isEmpty { badge(files.items.count) }
              if id == "inbox", activity.live.unread > 0 { badge(activity.live.unread) }
            }.font(.system(size: 12, weight: .medium)).foregroundColor(id == "focus" ? IslandColor.gold : .white.opacity(0.8))
              .padding(.horizontal, 6).frame(height: 30).contentShape(Rectangle())
          }.help(item.title)
        }
      }
      if !model.preferences.shortcuts.contains("focus") { Spacer(minLength: 1) }
      if let alert = activity.pending {
        IslandButton("查看提醒", alert.icon, color: IslandColor.mint, compact: true, iconOnly: true) {
          model.handle(alert, primary: false)
        }
      }
      Rectangle().fill(IslandColor.line).frame(width: 1, height: 16).padding(.horizontal, 4)
      IslandButton("自定灵动岛", "slider.horizontal.3", compact: true, iconOnly: true) { model.move(.edit) }
      IslandButton("收起", "chevron.up", compact: true, iconOnly: true) { model.move(.rest) }
    }.frame(maxWidth: .infinity, alignment: .leading)
  }
  private func badge(_ count: Int) -> some View {
    Text(verbatim: count > 99 ? "99+" : String(count)).monospacedDigit().font(.caption2)
      .padding(.horizontal, 5).frame(height: 16).background(Capsule().fill(Color.white.opacity(0.12)))
  }
}

@available(macOS 12, *)
struct IslandColumn: View {
  @ObservedObject var model: IslandModel
  let key: String
  let slot: String
  private var module: IslandModule { model.module(key) }

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      if key == "month" {
        if let session = model.session(slot) {
          ApplicationPanelView(session: session, previewing: true)
        } else { IslandEmpty(icon: "calendar", text: "月历暂不可用") }
      } else if IslandModule.widgets.contains(where: { $0.id == key }) {
        IslandSmallWidget(model: model, monitor: model.monitor, key: key)
      } else if key == "music" {
        widget
      } else if model.catalog.contains(where: { $0.id == key }) || key == "focus" {

        HStack(spacing: 5) {
          heading
          if key == "today", let tasks = model.sessions.provider(.tasks), model.sessions.provider(.schedule) != nil {
            IslandButton(tasks.label, tasks.icon, compact: true, iconOnly: true) { model.activate(tasks.key) }
          }
        }.frame(height: 21)
        widget
      } else {
        IslandEmpty(icon: "square.dashed", text: "模块暂不可用")
      }
    }.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }

  private var heading: some View {
    Button { model.activate(key) } label: {
      HStack(spacing: 7) {
        Image(systemName: module.icon)
        Text(module.title).font(.system(size: 13, weight: .semibold))
        Spacer(minLength: 1)
        if key == "today" { Text(Date(), format: .dateTime.month().day()).font(.system(size: 11)).foregroundColor(IslandColor.muted) }
        Image(systemName: "chevron.right").font(.system(size: 9, weight: .semibold)).foregroundColor(IslandColor.muted)
      }.lineLimit(1).frame(height: 21).contentShape(Rectangle())
    }.help("打开" + module.title)
  }

  @ViewBuilder private var widget: some View {
    switch key {
    case let k where k.hasPrefix("native.") || k.hasPrefix("plugin:"): model.extensions.view(k, model: model, compact: true)
    case "monitor": IslandMetrics(model: model, monitor: model.monitor)
    case "today":
      if let first = model.session(slot + ".first") {
        IslandProviderView(model: model, session: first, role: .schedule, compact: true).frame(height: 82)
      }
      if let second = model.session(slot + ".second") {
        Rectangle().fill(IslandColor.line).frame(height: 1)
        IslandProviderView(model: model, session: second, role: .tasks, compact: true)
      }
    case "music": IslandPlayerView(music: model.music, model: model, compact: true)
    case "jobs": IslandTasks(model: model, activities: model.activities, compact: true)
    case "tray": IslandShelf(model: model, files: model.files, compact: true)
    case "weather": IslandForecast(weather: model.weather, compact: true, animate: model.motionAllowed)
    case "devices": IslandBattery(model: model, devices: model.devices, compact: true)
    case "camera", "prompter", "clipboard", "inbox":
      IslandPrivateCard(model: model, key: key, activity: model.activities)
    default:
      if let session = model.session(slot), let provider = model.source(key) {
        IslandProviderView(model: model, session: session, role: provider.role, compact: true)
      }
    }
  }
}

@available(macOS 12, *)
private struct IslandPrivateCard: View {
  let model: IslandModel
  let key: String
  @ObservedObject var activity: IslandActivities
  var title: String {
    switch key {
    case "camera": return "点击后开启镜像"
    case "prompter": return "查看本机稿件"
    case "inbox": return activity.live.unread > 0 ? "\(activity.live.unread) 条未读通知" : "查看站内通知"
    default: return "点开查看剪贴板历史"
    }
  }
  var body: some View {
    Button { model.activate(key) } label: {
      IslandEmpty(icon: model.module(key).icon, text: title).contentShape(Rectangle())
    }
  }
}

@available(macOS 12, *)
struct IslandDetail: View {
  @ObservedObject var model: IslandModel
  let key: String
  var body: some View {
    VStack(spacing: 12) {
      IslandToolbar(title: model.module(key).title, model: model,
                    refresh: model.sessions.slots["detail"].flatMap { slot in
                      slot.session.fields.isEmpty && key != "compose" ? { model.sessions.refresh(slot) } : nil
                    })
      content.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }.padding(.horizontal, 20).padding(.bottom, 17).padding(.top, 26)
  }
  @ViewBuilder private var content: some View {
    switch key {
    case let k where k.hasPrefix("native.") || k.hasPrefix("plugin:"): model.extensions.view(k, model: model, compact: false)
    case "monitor":
      MacPerformancePanel(monitor: model.monitor) { tool in
        model.move(.rest)
        if tool == .clean { model.startCleanup?() }
        else { model.choose?(tool.id) }
      }
    case "tray": IslandShelf(model: model, files: model.files)
    case "jobs": IslandTasks(model: model, activities: model.activities)
    case "inbox": IslandInbox(model: model, activity: model.activities)
    case "clipboard": IslandClipboard(model: model, history: model.clipboard)
    case "music": IslandPlayerView(music: model.music, model: model)
    case "weather": IslandForecast(weather: model.weather, animate: model.motionAllowed)
    case "devices": IslandBattery(model: model, devices: model.devices)
    case "camera": IslandCameraView(camera: model.camera, model: model)
    case "prompter": IslandScriptView(service: model.voice, model: model)
    default:
      if let session = model.session("detail"), let source = model.source(key) {
        IslandProviderView(model: model, session: session, role: source.role)
      } else {
        IslandEmpty(icon: "square.dashed", text: "此板块暂不可用", detail: "请检查应用安装和权限")
      }
    }
  }
}
