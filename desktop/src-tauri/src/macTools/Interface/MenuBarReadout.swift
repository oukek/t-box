import AppKit

/// Menu-bar rates use decimal units just like the monitor. Limit the digit
/// count before laying out the columns, including at a rounding boundary.
struct MenuBarRate: Equatable {
  let upload: Bool
  let number: String
  let unit: String

  init(_ bytes: Int64?, upload: Bool) {
    self.upload = upload
    guard let bytes else { number = "—"; unit = ""; return }
    let units = ["B/s", "K/s", "M/s", "G/s", "T/s", "P/s", "E/s"]
    var value = Double(max(0, bytes))
    var index = 0
    while value.rounded() >= 1000 && index < units.count - 1 {
      value /= 1000
      index += 1
    }
    number = index > 0 && (value * 10).rounded() < 1000 ? String(format: "%.1f", value) : String(Int(value.rounded()))
    unit = units[index]
  }

  var label: String {
    (upload ? "上传 " : "下载 ") + (unit.isEmpty ? "采样中" : number + " " + unit)
  }
}

enum MenuBarReadout: Equatable {
  case text(String, reserve: String = "")
  case rates([MenuBarRate])

  init(_ gauge: MacGauge, _ snapshot: MacSnapshot) {
    switch gauge {
    case .network, .upload, .download:
      var rows = [MenuBarRate]()
      if gauge != .download { rows.append(.init(snapshot.traffic?.outgoing, upload: true)) }
      if gauge != .upload { rows.append(.init(snapshot.traffic?.incoming, upload: false)) }
      self = .rates(rows)
    case .memory: self = .text("内存 " + MacUnits.percent(snapshot.memory?.ram.percent), reserve: "内存 100%")
    case .cpu: self = .text("CPU " + MacUnits.percent(snapshot.cpu), reserve: "CPU 100%")
    case .gpu: self = .text("GPU " + MacUnits.percent(snapshot.gpu), reserve: "GPU 100%")
    case .disk: self = .text("磁盘 " + MacUnits.diskPercent(snapshot.disk?.percent), reserve: "磁盘 100.0%")
    case .fan:
      let rpm = snapshot.sensors.fans.max().map(String.init) ?? "—"
      self = .text(snapshot.sensors.fanless ? "无风扇" : rpm + "rpm", reserve: "88888rpm")
    case .temperature:
      let degrees = snapshot.sensors.cpu.map { String(Int($0.rounded())) } ?? "—"
      self = .text(degrees + "°C", reserve: "888°C")
    case .available:
      self = .text("余 " + (snapshot.disk.map { MacUnits.diskSize($0.free, compact: true) } ?? "—"), reserve: "余 8888.8G")
    }
  }

  var label: String {
    switch self {
    case .text(let value, _): return value
    case .rates(let rows): return rows.map(\.label).joined(separator: "，")
    }
  }
}

/// A template image keeps the system's tint, hover and click handling. Draw all
/// fields in their configured order so a two-line gauge can sit between titles.
@MainActor
enum MenuBarArtwork {
  private static let titleFont = NSFont.monospacedDigitSystemFont(ofSize: 13, weight: .medium)
  private static let smallFont = NSFont.monospacedDigitSystemFont(ofSize: 9, weight: .semibold)
  private static let height: CGFloat = 20
  private static let gap: CGFloat = 7

  private static func width(_ text: String, font: NSFont) -> CGFloat {
    (text as NSString).size(withAttributes: [.font: font]).width
  }

  private static func draw(_ text: String, font: NSFont, x: CGFloat, centerY: CGFloat) {
    let attributes: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: NSColor.black]
    let size = (text as NSString).size(withAttributes: attributes)
    let origin = NSPoint(x: x, y: centerY - size.height / 2)
    (text as NSString).draw(at: origin, withAttributes: attributes)
  }

  @MainActor private struct Columns {
    let font: NSFont
    let arrow: CGFloat
    let number: CGFloat
    let unit: CGFloat
    var width: CGFloat { arrow + number + 2 + unit }
    init(_ font: NSFont) {
      self.font = font
      arrow = ceil(font.pointSize)
      number = ceil(MenuBarArtwork.width("88.8", font: font))
      unit = ceil(MenuBarArtwork.width("M/s", font: font))
    }
  }
  private static let double = Columns(smallFont)
  private static let single = Columns(titleFont)

  private static func draw(_ row: MenuBarRate, in column: Columns, x: CGFloat, centerY: CGFloat) {
    let radius = column.font.pointSize * 0.29
    let sign: CGFloat = row.upload ? 1 : -1
    let mid = x + radius + 1
    let tip = NSPoint(x: mid, y: centerY + sign * radius)
    let arrow = NSBezierPath()
    arrow.lineWidth = column.font.pointSize * 0.145
    arrow.lineCapStyle = .round
    arrow.lineJoinStyle = .round
    arrow.move(to: NSPoint(x: mid, y: centerY - sign * radius))
    arrow.line(to: tip)
    arrow.move(to: NSPoint(x: mid - radius * 0.81, y: centerY + sign * radius * 0.15))
    arrow.line(to: tip)
    arrow.line(to: NSPoint(x: mid + radius * 0.81, y: centerY + sign * radius * 0.15))
    NSColor.black.setStroke()
    arrow.stroke()
    let edge = x + column.arrow + column.number
    draw(row.number, font: column.font, x: edge - width(row.number, font: column.font), centerY: centerY)
    draw(row.unit, font: column.font, x: edge + 2, centerY: centerY)
  }

  static func image(_ fields: [MenuBarReadout], icon: NSImage?) -> NSImage {
    render(fields, icon: icon).image
  }

  static func render(_ fields: [MenuBarReadout], icon: NSImage?) -> (image: NSImage, starts: [CGFloat]) {
    var cursor: CGFloat = icon == nil ? 0 : 18 + gap
    let offsets = fields.map { field in
      let x = cursor
      switch field {
      case .text(let value, let reserve):
        cursor += ceil(max(width(value, font: titleFont), width(reserve, font: titleFont)))
      case .rates(let rows): cursor += (rows.count == 2 ? double : single).width
      }
      cursor += gap
      return x
    }
    let image = NSImage(size: NSSize(width: cursor - gap, height: height), flipped: false) { _ in
      icon?.draw(in: NSRect(x: 0, y: 1, width: 18, height: 18))
      for (x, field) in zip(offsets, fields) {
        switch field {
        case .text(let value, _):
          draw(value, font: titleFont, x: x, centerY: height / 2)
        case .rates(let rows):
          for (index, row) in rows.enumerated() {
            let y: CGFloat = rows.count == 1 ? 10 : index == 0 ? 15 : 5
            draw(row, in: rows.count == 2 ? double : single, x: x, centerY: y)
          }
        }
      }
      return true
    }
    image.isTemplate = true
    return (image, offsets.map { $0 - gap / 2 })
  }
}
