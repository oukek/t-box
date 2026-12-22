import SwiftUI

/// Buttons carry an index into this notification. The main shell resolves that
/// index against the current account before opening any registered destination.
@available(macOS 12, *)
struct IslandInbox: View {
  @ObservedObject var model: IslandModel
  @ObservedObject var activity: IslandActivities
  var body: some View {
    VStack(spacing: 9) {
      if let rows = activity.live.messages, !rows.isEmpty {
        ScrollView {
          VStack(alignment: .leading, spacing: 10) {
            ForEach(rows) { row in
              VStack(alignment: .leading, spacing: 9) {
                HStack(alignment: .top, spacing: 10) {
                  Circle().fill(IslandColor.mint).frame(width: 6, height: 6).padding(.top, 5)
                  Text(verbatim: row.title).lineLimit(2).frame(maxWidth: .infinity, alignment: .leading)
                  IslandButton("标为已读", "checkmark", compact: true, iconOnly: true) {
                    model.perform("read", id: row.id)
                  }
                }
                if !row.actions.isEmpty {
                  HStack(spacing: 6) {
                    ForEach(Array(row.actions.enumerated()), id: \.offset) { index, title in
                      IslandButton(title, color: index == 0 ? IslandColor.mint : nil, compact: true) {
                        model.perform("message-" + String(index), id: row.id)
                      }
                    }
                  }.padding(.leading, 16)
                }
              }.padding(11).background(IslandColor.tile).cornerRadius(11)
            }
          }
        }
      } else {
        IslandEmpty(icon: "bell", text: activity.live.unread == 0 ? "暂无未读通知" : "在通知中心查看全部未读消息")
      }
      HStack {
        Text("\(activity.live.unread) 条未读").font(.callout).foregroundColor(IslandColor.muted)
        Spacer()
        IslandButton("打开通知中心", "arrow.up.right", color: IslandColor.mint, compact: true) { model.perform("inbox") }
      }
    }.disabled(model.transaction)
  }
}
