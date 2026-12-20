import AppKit

enum CaptureTool: String, CaseIterable, Codable {
  case select = "v", rectangle = "r", ellipse = "o", arrow = "a", pen = "p", highlight = "h"
  case text = "t", note = "b", number = "n", mosaic = "m", blur = "f", cover = "d", lens = "l"

  var info: (title: String, icon: String) {
    switch self {
    case .select: return ("选择与移动", "cursorarrow")
    case .rectangle: return ("矩形", "rectangle")
    case .ellipse: return ("椭圆", "oval")
    case .arrow: return ("箭头", "arrow.up.right")
    case .pen: return ("画笔", "pencil")
    case .highlight: return ("荧光笔", "highlighter")
    case .text: return ("文字", "character.textbox")
    case .note: return ("圈注", "bubble.left")
    case .number: return ("序号", "1.circle")
    case .mosaic: return ("马赛克", "square.grid.3x3.fill")
    case .blur: return ("模糊", "drop")
    case .cover: return ("实色遮挡", "rectangle.fill")
    case .lens: return ("局部放大", "plus.magnifyingglass")
    }
  }
  var privacy: Bool { self == .mosaic || self == .blur || self == .cover }
  var isText: Bool { self == .text || self == .note }
}

enum MarkOperation { case duplicate, forward, backward }

struct CaptureStyle: Codable, Equatable {
  var color = CaptureColor.palette[0]
  var width: CGFloat = 3
  var radius: CGFloat = 5
  var filled = false
  var dashed = false
  var ellipse = true
  var arrow = 1
  var font: CGFloat = 17
  var bold: Bool?
  var textBackground: Bool?
  var brush = false
  var diameter: CGFloat = 28
  var strength: CGFloat = 12
  var zoom: CGFloat = 2

  static func initial(_ tool: CaptureTool) -> CaptureStyle {
    var style = CaptureStyle()
    switch tool {
    case .highlight: style.color = CaptureColor.palette[2]; style.width = 16
    case .cover: style.color = CaptureColor.palette[7]
    case .blur: style.brush = true
    case .lens: style.color = CaptureColor.palette[6]
    default: break
    }
    return style
  }
}

struct CaptureMark: Identifiable, Equatable {
  var id = UUID()
  let tool: CaptureTool
  var style: CaptureStyle
  let scale: CGFloat
  var start: CGPoint
  var end: CGPoint
  var points = [CGPoint]()
  var label = CGPoint.zero
  var text = ""
  var number = 1

  var stroke: CGFloat { (tool.privacy ? style.diameter : style.width) * scale }
  var freehand: Bool { tool == .pen || tool == .highlight || (tool.privacy && style.brush) }
  var resizable: Bool { !freehand && ![.number, .text, .arrow].contains(tool) }
  var weight: NSFont.Weight { style.bold == true ? .bold : tool == .note ? .semibold : .medium }
  var font: NSFont { .systemFont(ofSize: style.font * scale, weight: weight) }
  var rect: CGRect { CGRect(between: start, and: end) }
  var bounds: CGRect {
    if freehand { return path.boundingBoxOfPath.expanded(stroke / 2) }
    switch tool {
    case .number: return CGRect(origin: start, size: .zero).expanded(13 * scale)
    case .text: return textRect
    case .arrow: return rect.expanded(stroke)
    default: return rect
    }
  }

  var textRect: CGRect {
    let pad: CGFloat = tool == .note ? 10 * scale : 2 * scale
    let size = ((text.isEmpty ? "输入说明" : text) as NSString).boundingRect(
      with: CGSize(width: 280 * scale, height: .greatestFiniteMagnitude),
      options: [.usesLineFragmentOrigin, .usesFontLeading], attributes: [.font: font])
    return CGRect(origin: tool == .note ? label : start, size: CGSize(
      width: ceil(size.width) + 2 * pad, height: ceil(size.height) + (tool == .note ? 14 : 4) * scale))
  }

  var lensRect: CGRect {
    let diameter = max(36 * scale, min(360 * scale, max(rect.width, rect.height) * style.zoom))
    return CGRect(origin: label, size: .zero).expanded(diameter / 2)
  }

  var path: CGPath {
    let path = CGMutablePath()
    path.move(to: start)
    if points.isEmpty { path.addLine(to: start.adding(CGPoint(x: 0.01, y: 0))); return path }
    var last = start
    for point in points {
      let mid = CGPoint(x: (point.x + last.x) / 2, y: (point.y + last.y) / 2)
      path.addQuadCurve(to: mid, control: last)
      last = point
    }
    path.addLine(to: last)
    return path
  }

  func hit(_ point: CGPoint, tolerance: CGFloat) -> Bool {
    if freehand {
      return path.copy(strokingWithWidth: stroke + 2 * tolerance, lineCap: .round,
                       lineJoin: .round, miterLimit: 1).contains(point)
    }
    if tool == .arrow {
      let d = end.minus(start), v = point.minus(start)
      let t = max(0, min(1, (v.x * d.x + v.y * d.y) / max(0.01, d.x * d.x + d.y * d.y)))
      return start.adding(CGPoint(x: d.x * t, y: d.y * t)).distance(point) <= tolerance + stroke / 2
    }
    return bounds.expanded(tolerance).contains(point)
  }

  mutating func move(by delta: CGPoint) {
    start = start.adding(delta)
    end = end.adding(delta)
    if freehand { points = points.map { $0.adding(delta) } }
    // Moving a callout target or lens sample must not also move its label.
  }

  mutating func placeLabel(in crop: CGRect, avoiding others: [CaptureMark]) {
    let size = tool == .lens ? lensRect.size : CGSize(width: min(190 * scale, crop.width), height: 42 * scale)
    let gap = 30 * scale
    let options = [
      CGPoint(x: rect.maxX + gap, y: rect.minY - size.height - gap),
      CGPoint(x: rect.maxX + gap, y: rect.maxY + gap),
      CGPoint(x: rect.minX - gap - size.width, y: rect.minY - gap - size.height),
      CGPoint(x: rect.minX - gap - size.width, y: rect.maxY + gap),
      CGPoint(x: rect.maxX + gap, y: rect.midY - size.height / 2),
      CGPoint(x: rect.minX - gap - size.width, y: rect.midY - size.height / 2),
    ].map { CGRect(origin: $0, size: size).placed(in: crop) }
    let busy = [rect] + others.flatMap { [$0.bounds, $0.tool == .note ? $0.textRect : .zero] }
    func penalty(_ candidate: CGRect) -> CGFloat {
      busy.reduce(0) { value, other in
        let overlap = candidate.intersection(other)
        return value + overlap.width * overlap.height
      }
    }
    guard let next = options.min(by: { penalty($0) < penalty($1) }) else { return }
    label = tool == .lens ? next.center : next.origin
  }
}
