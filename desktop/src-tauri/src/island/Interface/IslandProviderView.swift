import SwiftUI

/// A compact arrangement of the same validated actions used by the launcher. No application
/// name, endpoint, or business object is interpreted in the native renderer.
@available(macOS 12, *)
struct IslandProviderView: View {
  let model: IslandModel
  @ObservedObject var session: ApplicationPanel
  let role: IslandRole
  var compact = false
  private var composing: Bool { role == .notes && session.fields["note"] != nil }

  var body: some View {
    VStack(alignment: .leading, spacing: 5) {
      if let tree = session.content?.view {
        if composing {
          editor(tree)
        } else if role == .focus && tree.children?.first?.style == "title" {
          countdown(tree)
        } else if role == .schedule, !compact, let info = session.activity {
          agenda(tree, info)
        } else if compact && (role == .schedule || role == .tasks) {
          ScrollView(.vertical, showsIndicators: false) {
            VStack(alignment: .leading, spacing: 4) {
              ForEach(Array(rows(tree).enumerated()), id: \.offset) { _, node in simple(node) }
            }.frame(maxWidth: .infinity, alignment: .leading)
          }
        } else {
          ScrollView {
            PanelLayout(node: tree, fields: $session.fields, busy: session.busy, selected: nil,
                        copyIDs: Set((session.content?.actions ?? []).filter { $0.type == .copy }.map(\.id)),
                        invoke: session.invoke, submit: { session.submit() })
              .frame(maxWidth: .infinity, alignment: .leading)
          }
        }
      } else if session.busy {
        HStack(spacing: 7) {
          ProgressView().controlSize(.small)
          Text("正在读取").font(.callout).foregroundColor(IslandColor.muted)
        }.frame(maxWidth: .infinity, maxHeight: .infinity)
      }
      if !session.error.isEmpty {
        HStack {
          Text(session.error).font(.callout).foregroundColor(IslandColor.gold).lineLimit(2)
          if let request = session.request {
            IslandButton("重试", compact: true) { session.present(request, name: session.name, implicit: true, force: true) }
          }
        }
      }
    }.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
      .allowsHitTesting(!session.busy || session.content == nil)
  }

  private func agenda(_ tree: PanelNode, _ info: PanelActivity) -> some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 13) {
        Label(tree.children?.first?.text ?? info.detail, systemImage: "calendar")
          .foregroundColor(IslandColor.blue).font(.callout.monospacedDigit())
        Button { session.submit() } label: {
          HStack {
            Text(verbatim: info.title).font(.system(size: 20, weight: .semibold)).lineLimit(2)
              .fixedSize(horizontal: false, vertical: true)
            Spacer()
            Image(systemName: "arrow.up.right").foregroundColor(IslandColor.muted)
          }.contentShape(Rectangle())
        }.help("打开日程")
        ForEach(Array((tree.children ?? []).enumerated()), id: \.offset) { _, row in
          if row.style == "caption" { simple(row) }
        }
        HStack(spacing: 7) {
          if let join = session.content?.actions?.first(where: { $0.id == info.action && $0.type == .close }) {
            IslandButton(join.title, "video", color: IslandColor.mint) { session.invoke(join.id) }
          }
          if model.trackActivities, model.activities.meeting?.id == info.id, info.end.timeIntervalSinceNow > 120 {
            IslandButton("2 分钟后提醒", "clock", compact: true) {
              model.activities.snooze(.init(id: "meeting." + info.id, title: info.title, detail: info.detail,
                icon: "calendar", destination: "today", action: info.action, expires: info.end))
              model.notify("将在 2 分钟后提醒")
            }
          }
          Spacer(minLength: 1)
          if let more = tree.children?.first(where: { $0.kind == .button && $0.action != info.action }),
             let id = more.action, let title = more.text {
            IslandButton(title, compact: true) { session.invoke(id) }
          }
        }
        let others = (tree.children ?? []).filter { $0.kind == .item && $0.action != session.content?.primary }
        if !others.isEmpty {
          Divider()
          Text("其他安排").font(.caption).foregroundColor(IslandColor.muted)
          ForEach(others, id: \.action) { row in simple(row) }
        }
      }.frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 6)
    }
  }

  private func editor(_ tree: PanelNode) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      IslandEditor(placeholder: tree.children?.first?.text ?? "输入内容", text: Binding(
        get: { session.fields["note"] ?? "" }, set: { session.fields["note"] = $0 }
      ), limit: 2048).frame(minHeight: 58)
      HStack {
        if let message = tree.children?.first(where: { $0.kind == .text })?.text {
          Text(verbatim: message).font(.caption).foregroundColor(IslandColor.gold).lineLimit(2)
        } else {
          Text("\(session.fields["note"]?.utf16.count ?? 0) / 2048").font(.caption).foregroundColor(IslandColor.muted)
        }
        Spacer()
        ForEach(session.content?.actions ?? [], id: \.id) { item in
          IslandButton(item.title, color: item.id == session.selected ? IslandColor.mint : nil, compact: true) {
            session.invoke(item.id)
          }
        }
      }
    }
  }

  private func countdown(_ tree: PanelNode) -> some View {
    VStack(spacing: compact ? 7 : 17) {
      Spacer(minLength: 0)
      Group {
        if let info = session.activity {
          IslandCountdown(activity: info)
        } else {
          Text(verbatim: tree.children?.first?.text ?? "")
        }
      }.font(.system(size: compact ? 44 : 62, weight: .light, design: .rounded)).monospacedDigit().lineLimit(1)
      if compact, let info = session.activity {
        Text(info.paused ? "已暂停" : "预计 " + info.end.formatted(date: .omitted, time: .shortened) + " 结束")
          .font(.caption.monospacedDigit()).foregroundColor(IslandColor.muted)
      }
      ForEach(Array((tree.children ?? []).dropFirst().enumerated()), id: \.offset) { _, group in
        if group.kind == .row {
          HStack(spacing: compact ? 3 : 9) {
            ForEach(group.children ?? [], id: \.action) { node in
              IslandButton(node.text ?? "", color: node.style == "primary" ? IslandColor.gold : nil, compact: compact) {
                NSHapticFeedbackManager.defaultPerformer.perform(.alignment, performanceTime: .now)
                session.invoke(node.action ?? "")
              }
            }
          }
        } else { simple(group) }
      }
      Spacer(minLength: 0)
    }.frame(maxWidth: .infinity)
  }

  private func rows(_ node: PanelNode) -> [PanelNode] {
    if let children = node.children { return children.flatMap(rows) }
    return [node]
  }
  @ViewBuilder private func simple(_ node: PanelNode) -> some View {
    if let id = node.action {
      Button { session.invoke(id) } label: {
        HStack(spacing: 7) {
          if node.checked != nil {
            Image(systemName: node.checked == true ? "checkmark.circle.fill" : "circle")
              .foregroundColor(IslandColor.muted).font(.system(size: 14))
          }
          Text(verbatim: node.text ?? "").lineLimit(1).truncationMode(.tail)
            .font(.system(size: role == .schedule ? 14 : 12.5, weight: role == .schedule ? .semibold : .regular))
            .foregroundColor(node.kind == .button ? IslandColor.mint : .white.opacity(0.94))
          Spacer(minLength: 1)
          if let value = node.value, !value.isEmpty {
            Text(verbatim: value).font(.system(size: 11)).monospacedDigit().foregroundColor(IslandColor.muted).lineLimit(1)
          }
        }.frame(height: 23).contentShape(Rectangle())
      }.help(node.text ?? "")
    } else {
      Text(verbatim: node.text ?? "").font(.system(size: 12, weight: .medium))
        .foregroundColor(node.style == "accent" ? IslandColor.blue : IslandColor.muted).lineLimit(2)
    }
  }
}

@available(macOS 12, *)
struct IslandTasks: View {
  @ObservedObject var model: IslandModel
  @ObservedObject var activities: IslandActivities
  var compact = false
  private var jobs: [IslandLive.TaskRow] {
    let tasks = activities.live.tasks
    return tasks.filter(\.active) + tasks.filter { !$0.active }
  }
  var body: some View {
    if jobs.isEmpty {
      IslandEmpty(icon: "checkmark.circle", text: "当前没有后台任务")
    } else {
      ScrollView {
        VStack(spacing: 11) {
          ForEach(jobs.prefix(compact ? 3 : 20)) { job in
            HStack(spacing: 9) {
              Image(systemName: job.icon).foregroundColor(IslandColor.blue).font(.system(size: 18))
              VStack(alignment: .leading, spacing: 5) {
                Text(verbatim: job.title).lineLimit(1).truncationMode(.middle)
                HStack {
                  Text(verbatim: job.stage).lineLimit(1)
                  Spacer()
                  if let percent = job.progress { Text("\(percent)%").monospacedDigit() }
                }.font(.caption).foregroundColor(IslandColor.muted)
                if job.active, let percent = job.progress {
                  GeometryReader { proxy in
                    Capsule().fill(IslandColor.mint).frame(width: proxy.size.width * CGFloat(min(100, max(0, percent))) / 100)
                  }.frame(height: 3).background(Capsule().fill(IslandColor.line))
                }
              }
              if !compact {
                if job.retry { IslandButton("重试", compact: true) { model.perform("retry", id: job.id) } }
                if job.active { IslandButton("取消", compact: true) { model.perform("cancel", id: job.id) } }
                if job.status == "completed" {
                  IslandButton("查看结果", color: IslandColor.mint, compact: true) { model.perform("result", id: job.id) }
                }
              }
            }.padding(.vertical, 4)
          }
        }.disabled(model.transaction)
      }
    }
  }
}
