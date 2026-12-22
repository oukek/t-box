import SwiftUI
import UniformTypeIdentifiers

@available(macOS 12, *)
struct IslandAlbum: View {
  @ObservedObject var music: IslandMusic
  let dimension: CGFloat
  var body: some View {
    ZStack {
      if let image = music.artwork {
        Image(nsImage: image).resizable().scaledToFill()
      } else {
        LinearGradient(colors: [Color(red: 0.53, green: 0.32, blue: 0.40), Color(red: 0.14, green: 0.21, blue: 0.32)],
                       startPoint: .topLeading, endPoint: .bottomTrailing)
        Image(systemName: "music.note").font(.system(size: dimension * 0.46, weight: .medium)).foregroundColor(.white.opacity(0.80))
      }
    }.frame(width: dimension, height: dimension).clipShape(RoundedRectangle(cornerRadius: dimension * 0.2, style: .continuous))
  }
}

@available(macOS 12, *)
struct IslandPlayerView: View {
  @ObservedObject var music: IslandMusic
  let model: IslandModel
  var compact = false
  @State private var seeking: Double?

  var body: some View {
    VStack(alignment: .leading, spacing: compact ? 12 : 11) {
      if let track = music.track {
        HStack(spacing: 12) {
          Button { if compact { model.activate("music") } else { openPlayer() } } label: {
            HStack(spacing: 11) {
              IslandAlbum(music: music, dimension: compact ? 61 : 52)
              VStack(alignment: .leading, spacing: 5) {
                Text(verbatim: track.title).font(.system(size: 15, weight: .semibold))
                Text(verbatim: track.artist).font(.system(size: 12)).foregroundColor(IslandColor.muted)
                if compact {
                  Label(track.playing ? "正在播放" : "暂停", systemImage: "waveform")
                    .font(.system(size: 10)).foregroundColor(IslandColor.gold)
                }
              }.lineLimit(1)
            }.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
          }
          if !compact { controls }
        }
        TimelineView(.periodic(from: .now, by: 1)) { context in
          let elapsed = seeking ?? track.elapsed(at: context.date)
          VStack(spacing: 5) {
            GeometryReader { proxy in
              ZStack(alignment: .leading) {
                Capsule().fill(.white.opacity(0.16)).frame(height: 4)
                Capsule().fill(IslandColor.gold).frame(width: proxy.size.width * min(1, elapsed / max(1, track.duration)), height: 4)
              }.frame(height: 14).contentShape(Rectangle())
                .gesture(DragGesture(minimumDistance: 0).onChanged { value in
                  seeking = max(0, min(1, value.location.x / max(proxy.size.width, 1))) * track.duration
                }.onEnded { _ in
                  if let seeking, track.duration > 0 { music.refresh(.seek(seeking)) }
                  seeking = nil
                })
            }.frame(height: 14)
            HStack {
              Text(verbatim: islandClock(elapsed))
              Spacer()
              Text(verbatim: islandClock(track.duration))
            }.font(.system(size: 10)).monospacedDigit().foregroundColor(IslandColor.muted)
          }
        }
        if compact { controls }
        else { lyrics(track) }
      } else {
        IslandEmpty(icon: "music.note", text: music.pending ? "正在连接播放器" : music.status.isEmpty ? "选择播放器" : music.status,
                    detail: compact ? nil : "仅控制已打开的播放器，连接时可能需要自动化权限。")
        if music.denied {
          IslandButton("前往自动化设置", "arrow.up.right", color: IslandColor.mint, compact: true) {
            model.reviewPermission(.automation)
          }
        } else if music.source != nil {
          HStack {
            IslandButton("打开播放器", compact: true, action: openPlayer)
            IslandButton(music.needsConsent ? "授权连接" : "重新连接", compact: true) { music.refresh(prompt: true) }
          }
        }
      }
      if !compact || music.track == nil {
        HStack(spacing: 6) {
          ForEach(IslandPlayer.allCases, id: \.rawValue) { player in
            IslandButton(player.name, color: player == music.source ? IslandColor.gold : nil, compact: true) {
              model.changePlayer(player)
            }
          }
          if music.source != nil { IslandButton("断开", compact: true) { model.changePlayer(nil) } }
          if !compact, music.track != nil {
            Spacer()
            IslandButton("导入歌词", "text.badge.plus", compact: true, action: importLyrics)
          }
        }
      }
    }
  }

  private var controls: some View {
    HStack(spacing: 12) {
      if compact { Spacer(minLength: 0) }
      Button { music.refresh(.previous) } label: { Image(systemName: "backward.fill").frame(width: 26, height: 32) }.help("上一首")
      Button { music.refresh(.toggle) } label: {
        Image(systemName: music.track?.playing == true ? "pause.fill" : "play.fill")
          .font(.system(size: 14, weight: .medium)).foregroundColor(.black)
          .frame(width: 34, height: 34).background(Circle().fill(.white))
      }.help("播放或暂停")
      Button { music.refresh(.next) } label: { Image(systemName: "forward.fill").frame(width: 26, height: 32) }.help("下一首")
      if compact {
        Spacer(minLength: 0)
        Button { model.activate("music") } label: { Image(systemName: "text.quote") }.help("歌词与播放源")
      }
    }.disabled(music.pending)
  }

  private func lyrics(_ track: IslandPlayer.Track) -> some View {
    TimelineView(.periodic(from: .now, by: 1)) { context in
      let highlighted = music.lyrics.last(where: { ($0.time ?? .infinity) <= track.elapsed(at: context.date) })?.id
      ScrollViewReader { proxy in
        ScrollView {
          if music.lyrics.isEmpty {
            Text(music.status.isEmpty ? "播放器未提供歌词，可导入本机 LRC 或 TXT" : music.status)
              .foregroundColor(IslandColor.muted).frame(maxWidth: .infinity).padding(.top, 34)
          }
          VStack(spacing: 8) {
            ForEach(music.lyrics) { line in
              Button {
                if let time = line.time { music.refresh(.seek(time)) }
              } label: {
                Text(verbatim: line.text).font(.system(size: 14, weight: .medium))
                  .foregroundColor(highlighted == line.id ? IslandColor.gold : line.time == nil ? .white : IslandColor.muted)
                  .multilineTextAlignment(.center).frame(maxWidth: .infinity)
              }.id(line.id)
            }
          }
        }.onChange(of: highlighted) { id in if let id { proxy.scrollTo(id, anchor: .center) } }
      }
    }
  }
  private func importLyrics() {
    let sheet = NSOpenPanel()
    sheet.allowedContentTypes = [UTType.plainText, UTType(filenameExtension: "lrc") ?? .text]
    sheet.canChooseDirectories = false
    sheet.allowsMultipleSelection = false
    model.chooseLyrics(sheet)
  }
  private func openPlayer() {
    guard let application = music.source?.bundleID, let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: application) else {
      model.notify("未安装该播放器")
      return
    }
    NSWorkspace.shared.openApplication(at: url, configuration: .init()) { _, _ in }
  }
}
