import SwiftUI
import UniformTypeIdentifiers

@available(macOS 12, *)
extension CaptureController {
  func dismissMessage() {
    message?.close()
    message?.contentView = nil
    message = nil
  }

  func showMessage(title: String, detail: String, icon: String = "viewfinder",
                   actions: [CaptureMessage.Action] = [], cancel: (() -> Void)? = nil) {
    guard let screen = preferredScreen else { return }
    dismissMessage()
    let panel = CapturePanel(frame: .zero, level: .floating)
    message = panel
    let close: () -> Void = { [weak self] in self?.dismissMessage(); cancel?() }
    let options = actions.isEmpty ? [CaptureMessage.Action("知道了", CaptureTheme.mint, run: close)] :
      actions.map { action in
        CaptureMessage.Action(action.title, action.accent) { [weak self] in self?.dismissMessage(); action.run() }
      }
    panel.host(CaptureMessage(title: title, detail: detail, icon: icon, actions: options),
               centeredOn: screen.visibleFrame.center, in: screen.visibleFrame)
    panel.dismiss = close
    panel.onKey = { event in
      if event.keyCode == 53 { close(); return true }
      return false
    }
    panel.makeKeyAndOrderFront(nil)
  }

  func chooseDelay() {
    var actions = [CaptureMessage.Action("取消") {}]
    for delay in [3, 5, 10] {
      actions.append(.init("\(delay) 秒", delay == 3 ? CaptureTheme.mint : nil) { [weak self] in self?.delay(delay) })
    }
    showMessage(title: "延时截图", detail: "倒计时期间可切换窗口或展开菜单，时间到后框选截图。", icon: "timer", actions: actions)
  }

  func offerRetry(_ text: String, for command: CaptureShortcut) {
    showMessage(title: "无法开始截图", detail: text, actions: [
      .init("取消") {},
      .init("重试", CaptureTheme.mint) { [weak self] in self?.begin(command) },
    ])
  }

  func permission(_ command: CaptureShortcut) {
    let granted = CGPreflightScreenCaptureAccess()
    if granted { begin(command); return }
    let prompted = UserDefaults.standard.bool(forKey: "ark.capture.didAskForScreen")
    var actions = [CaptureMessage.Action("取消") {}]
    if prompted {
      actions.append(.init("打开系统设置") { [weak self] in
        guard let self else { return }
        let ticket = self.generation
        MacSettings.open(.screen, from: nil) { [weak self] in
          guard let self, self.generation == ticket, self.settings != nil,
                self.message == nil, self.editors.isEmpty, self.activity == nil else { return }
          guard CGPreflightScreenCaptureAccess() else { self.permission(command); return }
          self.showMessage(title: "屏幕录制权限已开启", detail: "切换到要截取的内容后，再开始截图。",
            actions: [.init("取消") {}, .init("开始截图", CaptureTheme.mint) { [weak self] in self?.begin(command) }])
        }
      })
      actions.append(.init("重新检查", CaptureTheme.mint) { [weak self] in self?.begin(command) })
    } else {
      actions.append(.init("请求授权", CaptureTheme.mint) { [weak self] in
        UserDefaults.standard.set(true, forKey: "ark.capture.didAskForScreen")
        _ = CGRequestScreenCaptureAccess()
        self?.begin(command)
      })
    }
    showMessage(title: "需要屏幕录制权限", detail: prompted
      ? "请在「隐私与安全性」的屏幕录制权限中允许方舟，再点重新检查。系统提示时请退出并重新打开方舟。"
      : "截图、取色或录屏需要读取屏幕内容。图片在本机处理。仅在你点击翻译后发送确认过的文字，录屏需另行确认。", actions: actions)
  }

  func saveCapture(_ data: Data, from editor: CaptureEditor) {
    saveCapture(data, from: editor, format: .png, finalPNG: data)
  }
}
