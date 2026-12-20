import AppKit

final class EditingGesture {
  enum Mode {
    case crop
    case moveCrop(CGRect)
    case sizeCrop(CGRect, ResizeHandle)
    case draw
    case move(CaptureMark, label: Bool)
    case resize(CaptureMark, ResizeHandle)
    case endpoint(CaptureMark, start: Bool)
  }

  let mode: Mode
  let start: CGPoint
  let document: CaptureDocument
  private var last: CGPoint
  private var origin: CGPoint
  private var translated = false
  private var crossedThreshold = false

  init(at point: CGPoint, document doc: CaptureDocument, pan: Bool) {
    start = point
    last = point
    origin = point
    document = doc
    let crop = doc.selection, radius = doc.geometry.sx * 7
    doc.begin()
    if pan && !crop.isEmpty {
      mode = .moveCrop(crop)
    } else if let handle = ResizeHandle.hit(point, in: crop, radius: radius) {
      mode = .sizeCrop(crop, handle)
    } else if !crop.contains(point) {
      mode = .crop
    } else if doc.tool == .select {
      if let mark = doc.chosen {
        if mark.resizable, let handle = ResizeHandle.hit(point, in: mark.bounds, radius: radius, edges: false) {
          mode = .resize(mark, handle)
          return
        }
        if mark.tool == .arrow, min(mark.start.distance(point), mark.end.distance(point)) <= radius {
          mode = .endpoint(mark, start: mark.start.distance(point) <= radius)
          return
        }
      }
      for mark in doc.marks.reversed() {
        let label = (mark.tool == .note && mark.textRect.contains(point)) ||
          (mark.tool == .lens && mark.lensRect.contains(point))
        if label || mark.hit(point, tolerance: radius * 0.6) {
          doc.selected = mark.id
          mode = .move(mark, label: label)
          return
        }
      }
      doc.selected = nil
      mode = .moveCrop(crop)
    } else {
      mode = .draw
      doc.append(doc.makeMark(at: point))
    }
  }

  var adjustingSelection: Bool {
    switch mode {
    case .crop, .sizeCrop, .moveCrop: return true
    default: return false
    }
  }

  func update(_ raw: CGPoint, shift: Bool, space: Bool) {
    let doc = document, limit = doc.geometry.extent, delta = raw.minus(start)
    let p = raw.clamped(to: doc.selection.isEmpty ? limit : doc.selection)
    let aligned = CGPoint(x: delta.x.rounded(), y: delta.y.rounded())
    if start.distance(raw) > 2 * doc.geometry.sx { crossedThreshold = true }
    defer { last = raw }
    switch mode {
    case .crop:
      guard crossedThreshold else { return }
      if space && !doc.selection.isEmpty {
        let next = doc.selection.offset(raw.minus(last)).placed(in: limit)
        let offset = next.origin.minus(doc.selection.origin)
        origin = origin.adding(offset)
        doc.crop(next, newSelection: true)
        translated = true
      } else {
        let to = shift ? raw.snapped(from: origin, arrow: false).clamped(to: limit) : raw
        let rect = doc.ratio?.crop(from: origin, to: raw, within: limit) ?? CGRect(between: origin, and: to)
        doc.crop(rect, newSelection: true)
      }
    case .moveCrop(let original):
      doc.crop(original.offset(aligned).placed(in: limit))
    case .sizeCrop(let original, let handle):
      guard crossedThreshold else { return }
      doc.crop(doc.ratio?.resize(original, handle: handle, to: raw, in: limit) ??
        handle.resize(original, to: raw, limit: limit, proportional: shift))
    case .draw:
      guard var mark = doc.chosen else { return }
      if mark.freehand {
        if shift && !mark.tool.privacy {
          mark.points = [p.snapped(from: start, arrow: true).clamped(to: doc.selection)]
        } else if (mark.points.last ?? start).distance(p) >= max(0.5, doc.geometry.sx / 2) {
          mark.points.append(p)
        }
      } else if mark.tool != .text && mark.tool != .number {
        let to = shift ? p.snapped(from: start, arrow: mark.tool == .arrow).clamped(to: doc.selection) : p
        mark.end = to
        if mark.tool == .lens { mark.placeLabel(in: doc.selection, avoiding: Array(doc.marks.dropLast())) }
      }
      doc.replace(mark)
    case .move(var mark, let label):
      if label { mark.label = mark.label.adding(aligned).clamped(to: limit) }
      else { mark.move(by: aligned) }
      doc.replace(mark)
    case .resize(var mark, let handle):
      let rect = handle.resize(mark.bounds, to: raw, limit: limit, proportional: shift)
      if rect.width > 1 && rect.height > 1 {
        mark.start = rect.origin
        mark.end = CGPoint(x: rect.maxX, y: rect.maxY)
        doc.replace(mark)
      }
    case .endpoint(var mark, let movingStart):
      let anchor = movingStart ? mark.end : mark.start
      let new = shift ? p.snapped(from: anchor, arrow: true) : p
      if movingStart { mark.start = new } else { mark.end = new }
      doc.replace(mark)
    }
  }

  /// A newly-created text mark stays in this transaction until the native text view commits.
  func finish(at point: CGPoint, shift: Bool) -> CaptureMark? {
    if point != last && !translated { update(point, shift: shift, space: false) }
    let doc = document
    if case .crop = mode, !crossedThreshold { doc.cancel(); return nil }
    if adjustingSelection, doc.selection.isEmpty { doc.cancel(); return nil }
    if case .draw = mode, var mark = doc.chosen {
      if mark.tool != .text && mark.tool != .number && !mark.freehand &&
          (mark.tool == .arrow ? mark.start.distance(mark.end) < 2 : min(mark.rect.width, mark.rect.height) < 2) {
        doc.cancel()
        return nil
      }
      if mark.tool.isText {
        if mark.tool == .note {
          mark.placeLabel(in: doc.selection, avoiding: Array(doc.marks.dropLast()))
          doc.replace(mark)
        }
        return mark
      }
    }
    doc.commit()
    return nil
  }
}
