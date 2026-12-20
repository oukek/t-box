import SwiftUI

@available(macOS 12, *)
extension CaptureController {
  func refreshRecovery() {
    recoveryChanged?(archive?.pending().isEmpty == false)
  }

  func showRecovery() {
    guard let screen = preferredScreen, let archive else { return }
    let pending = archive.pending()
    guard !pending.isEmpty else {
      showMessage(title: "没有待保存的录屏", detail: "录制结束后，可以从这里继续保存。", icon: "film")
      refreshRecovery()
      return
    }
    let panel = CapturePanel(frame: .zero, level: .floating)
    message = panel
    let close: () -> Void = { [weak self] in self?.dismissMessage() }
    panel.host(RecoveryView(items: pending, close: close, open: { [weak self] item in
      self?.dismissMessage()
      self?.pendingMovie(item)
    }), centeredOn: screen.visibleFrame.center, in: screen.visibleFrame)
    panel.dismiss = close
    panel.onKey = { event in
      if event.keyCode == 53 { close(); return true }
      return false
    }
    panel.makeKeyAndOrderFront(nil)
  }

  func pendingMovie(_ item: MovieArchive.Item, reason: String? = nil) {
    guard let archive, archive.pending().contains(where: { $0.id == item.id }) else { return }
    let size = ByteCountFormatter.string(fromByteCount: Int64(item.bytes), countStyle: .file)
    let detail = (reason.map { $0 + "\n" } ?? "") +
      (item.interrupted ? "录制异常中断，末尾可能缺失。可尝试保存已封装的片段。" : "已在本机保留 \(size)，可以稍后从快速启动搜索「待保存的录屏」。")
    showMessage(title: "录屏尚未保存", detail: detail, icon: "film", actions: [
      .init("丢弃…") { [weak self] in self?.confirmDiscard(item) },
      .init("稍后") {},
      .init("选择位置…", CaptureTheme.mint) { [weak self] in self?.saveMovie(item) },
    ])
  }

  private func confirmDiscard(_ item: MovieArchive.Item) {
    guard let archive else { return }
    let back: () -> Void = { [weak self] in self?.pendingMovie(item) }
    showMessage(title: "丢弃这段录屏？", detail: "将删除本机未保存的临时视频，之后无法恢复。",
      icon: "trash", actions: [
        .init("返回", run: back),
        .init("确认丢弃", CaptureTheme.coral) { [weak self] in
          do { try archive.discard(item.url); self?.refreshRecovery() }
          catch { self?.pendingMovie(item, reason: "未能删除本机录屏，请稍后再试。") }
        },
      ], cancel: back)
  }

  func saveMovie(_ item: MovieArchive.Item) {
    guard savePanel == nil, let archive, archive.pending().contains(where: { $0.id == item.id }) else { return }
    let ticket = generation
    let panel = CaptureSave.panel(video: true, at: item.date)
    savePanel = panel
    panel.begin { [weak self] response in
      guard let self, self.generation == ticket else { return }
      self.savePanel = nil
      guard response == .OK, let url = panel.url else { self.pendingMovie(item); return }
      let temporaryRoot = archive.directory.deletingLastPathComponent().resolvingSymlinksInPath()
      let destination = url.deletingLastPathComponent().resolvingSymlinksInPath()
      guard destination != temporaryRoot && !destination.path.hasPrefix(temporaryRoot.path + "/") else {
        self.pendingMovie(item, reason: "请选择临时目录以外的保存位置。")
        return
      }
      self.showMessage(title: "正在保存录屏", detail: "正在检查视频并写入所选位置…", icon: "film",
        actions: [.init("取消保存") { [weak self] in self?.screenTask?.cancel() }],
        cancel: { [weak self] in self?.screenTask?.cancel() })
      self.screenTask = Task { [weak self] in
        let valid = await MovieArchive.playable(item.url)
        guard let self, self.generation == ticket else { return }
        if !valid {
          self.screenTask = nil
          self.pendingMovie(item, reason: "尚无可播放的完整片段，原始临时文件已保留。")
          return
        }
        do {
          try Task.checkCancellation()
          let copying = Task.detached(priority: .userInitiated) {
            try CaptureSave.copyMovie(item.url, to: url, cancelled: { Task.isCancelled })
          }
          try await withTaskCancellationHandler(operation: { try await copying.value }, onCancel: { copying.cancel() })
          guard self.generation == ticket else { return }
          self.screenTask = nil
          let verified = await MovieArchive.playable(url)
          guard self.generation == ticket else { return }
          guard verified else { throw CaptureFailure("视频校验未通过") }
          try archive.discard(item.url)
          self.refreshRecovery()
          self.showMessage(title: "录屏已保存", detail: url.lastPathComponent, icon: "checkmark.circle", actions: [
            .init("完成") {},
            .init("在访达中显示", CaptureTheme.mint) { NSWorkspace.shared.activateFileViewerSelecting([url]) },
          ])
        } catch {
          guard self.generation == ticket else { return }
          self.screenTask = nil
          self.pendingMovie(item, reason: error is CancellationError ? nil : "保存失败，请检查剩余空间、写入权限或选择其他位置。")
        }
      }
    }
  }
}

@available(macOS 12, *)
private struct RecoveryView: View {
  let items: [MovieArchive.Item]
  let close: () -> Void
  let open: (MovieArchive.Item) -> Void
  var body: some View {
    CaptureCard {
      VStack(alignment: .leading, spacing: 12) {
        HStack {
          Label("待保存的录屏", systemImage: "film").font(.headline)
          Spacer()
          CaptureIcon(title: "关闭", symbol: "xmark", size: 24, run: close)
        }
        ScrollView {
          VStack(spacing: 7) {
            ForEach(items) { item in
              Button { open(item) } label: {
                HStack {
                  VStack(alignment: .leading, spacing: 4) {
                    Text(item.date.formatted(date: .abbreviated, time: .standard))
                    Text(item.interrupted ? "录制中断 · 末尾可能缺失" : "仅保留在当前 Mac")
                      .font(.caption).foregroundColor(item.interrupted ? CaptureTheme.coral : CaptureTheme.subtle)
                  }
                  Spacer()
                  Text(ByteCountFormatter.string(fromByteCount: Int64(item.bytes), countStyle: .file)).font(.caption)
                  Image(systemName: "chevron.right")
                }.padding(11).background(Color.white.opacity(0.055)).cornerRadius(10).contentShape(Rectangle())
              }.buttonStyle(.plain)
            }
          }
        }.frame(height: min(330, CGFloat(items.count) * 68))
      }.frame(width: 390)
    }
  }
}
