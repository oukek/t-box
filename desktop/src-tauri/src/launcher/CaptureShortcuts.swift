import AppKit

/// Native-only commands. No SDK or script handler takes a screenshot or accepts an output path.
enum CaptureShortcut: String, CaseIterable {
  case combine = "capture:combine"
  case translate = "capture:translate", protect = "capture:protect", table = "capture:table"
  case history = "capture:history", pins = "capture:pins", passthrough = "capture:passthrough"
  case screenshot = "capture", record = "capture:record", color = "capture:color"
  case text = "capture:text", qr = "capture:qr", scroll = "capture:scroll"
  case window = "capture:window", timer = "capture:timer", recover = "capture:recover"

  var info: (title: String, icon: String, aliases: [String]) {
    switch self {
    case .combine: return ("图片拼接", "photo.on.rectangle", ["拼图", "截图拼接", "图片拼图", "合并图片"])
    case .translate: return ("截图翻译", "character.book.closed", ["翻译", "截屏翻译"])
    case .protect: return ("截图敏感遮挡", "eye.slash", ["打码", "隐私遮挡", "自动遮挡"])
    case .table: return ("截图转表格", "tablecells", ["图片转表格", "截图转Excel", "识别表格"])
    case .history: return ("截图历史", "photo.on.rectangle.angled", ["历史截图", "截图记录", "截图库"])
    case .pins: return ("隐藏或显示贴图", "pin.slash", ["贴图", "隐藏贴图", "显示贴图", "恢复贴图"])
    case .passthrough: return ("切换贴图穿透", "cursorarrow.rays", ["贴图穿透", "鼠标穿透", "取消穿透"])
    case .screenshot: return ("截图", "viewfinder", ["截屏", "屏幕截图", "标注", "screenshot", "capture"])
    case .record: return ("录屏", "video", ["屏幕录制", "录像", "record", "mp4"])
    case .color: return ("屏幕取色", "eyedropper", ["取色", "吸色", "拾色器", "color", "hex"])
    case .text: return ("截图取字", "text.viewfinder", ["提取文字", "取字", "识别文字", "OCR"])
    case .qr: return ("识别二维码", "qrcode.viewfinder", ["二维码", "扫码", "QR"])
    case .scroll: return ("滚动长截图", "rectangle.portrait", ["长截图", "滚动截图", "长截屏", "长图"])
    case .window: return ("窗口截图", "macwindow", ["截窗口", "窗口取景"])
    case .timer: return ("延时截图", "timer", ["定时截图", "延迟截图", "倒计时截图"])
    case .recover: return ("待保存的录屏", "film", ["恢复录屏", "未保存录屏", "录屏恢复"])
    }
  }

  static var supported: Bool {
    if #available(macOS 12.3, *) { return true }
    return false
  }

  static var commands: [[String: Any]] {
    guard supported else { return [] }
    return allCases.filter { $0 != .recover }.map { tool in
      var row: [String: Any] = ["id": tool.rawValue, "title": tool.info.title, "nativeMenu": true]
      if tool == .screenshot { row["defaultKey"] = "Ctrl+Cmd+X" }
      return row
    }
  }

  static func reserved(_ name: String) -> Bool {
    supported && allCases.contains { tool in
      ([tool.info.title] + tool.info.aliases).contains { $0.caseInsensitiveCompare(name) == .orderedSame }
    }
  }
}
