import AppKit

/// One checkpoint per gesture, including the entire label-editing phase of a callout.
/// Array copy-on-write keeps immutable strokes shared across undo states.
final class CaptureDocument {
  struct State: Equatable {
    var selection = CGRect.zero
    var window: WindowTarget?
    var marks = [CaptureMark]()
    var lastNumber = 0
    var ratio: SelectionRatio?
  }

  let geometry: CaptureGeometry
  let image: CGImage
  let scale: CGFloat
  private(set) var state = State()
  private(set) var revision = 0
  private var undoStack = [State]()
  private var redoStack = [State]()
  private var checkpoint: State?
  var styles = [CaptureTool: CaptureStyle]()
  var tool: CaptureTool = .select
  var ratio: SelectionRatio? { state.ratio }
  var selected: UUID?
  var selection: CGRect { state.selection }
  var marks: [CaptureMark] { state.marks }
  var chosen: CaptureMark? { state.marks.first { $0.id == selected } }
  var currentTool: CaptureTool { chosen?.tool ?? (tool == .select ? .rectangle : tool) }
  var style: CaptureStyle { chosen?.style ?? style(for: currentTool) }
  var canUndo: Bool { !undoStack.isEmpty }
  var canRedo: Bool { !redoStack.isEmpty }
  var privacy: [CaptureMark] { marks.filter { $0.tool.privacy && $0.bounds.intersects(selection) } }

  init(_ image: CGImage, screen: CGRect, fit: Bool = false) {
    self.image = image
    geometry = CaptureGeometry(screen: screen, pixels: image.extent.size, fit: fit)
    scale = min(6, max(1, geometry.sx))
    if fit { state.selection = image.extent }
  }

  func style(for tool: CaptureTool) -> CaptureStyle { styles[tool] ?? .initial(tool) }

  func use(_ tool: CaptureTool) {
    selected = nil
    self.tool = tool
  }

  func begin() {
    if checkpoint == nil { checkpoint = state }
  }

  func commit() {
    guard let previous = checkpoint else { return }
    checkpoint = nil
    guard previous != state else { return }
    undoStack.append(previous)
    if undoStack.count > 80 { undoStack.removeFirst() }
    redoStack.removeAll()
    revision &+= 1
  }

  func cancel() {
    guard let previous = checkpoint else { return }
    state = previous
    checkpoint = nil
    selected = nil
    revision &+= 1
  }

  func undo(redo: Bool = false) {
    guard checkpoint == nil, let previous = redo ? redoStack.popLast() : undoStack.popLast() else { return }
    if redo { undoStack.append(state) } else { redoStack.append(state) }
    state = previous
    selected = nil
    revision &+= 1
  }

  func crop(_ rect: CGRect, newSelection: Bool = false) {
    state.selection = geometry.selection(rect)
    if newSelection || state.window?.rect.intersects(state.selection) == false { state.window = nil }
    selected = nil
  }

  func selectArea(_ rect: CGRect, window: WindowTarget? = nil, ratio: SelectionRatio? = nil) {
    begin()
    crop(rect)
    state.window = window.flatMap { $0.rect.intersects(state.selection) ? $0 : nil }
    state.ratio = ratio
    commit()
    use(.select)
  }

  func append(_ mark: CaptureMark) {
    state.marks.append(mark)
    if mark.tool == .number { state.lastNumber = mark.number }
    selected = mark.id
  }

  func replace(_ mark: CaptureMark) {
    guard let index = state.marks.firstIndex(where: { $0.id == mark.id }) else { return }
    state.marks[index] = mark
  }

  func delete() {
    guard let selected else { return }
    begin()
    state.marks.removeAll { $0.id == selected }
    self.selected = nil
    commit()
  }

  /// Privacy masks are always composed before drawing, and cannot be reordered
  /// behind a magnifier or mixed into the editable annotation layer.
  func edit(_ operation: MarkOperation) {
    guard var mark = chosen, !mark.tool.privacy,
          let index = state.marks.firstIndex(where: { $0.id == mark.id }) else { return }
    begin()
    switch operation {
    case .duplicate:
      mark.id = UUID()
      let distance = scale * 14
      let box = mark.bounds
      let proposed = box.offsetBy(dx: box.maxX + distance > selection.maxX ? -distance : distance,
                                  dy: box.maxY + distance > selection.maxY ? -distance : distance)
      let delta = proposed.placed(in: selection).origin.minus(box.origin)
      mark.move(by: delta)
      if mark.tool == .note || mark.tool == .lens {
        mark.label = mark.label.adding(delta)
        let current = mark.tool == .note ? mark.textRect : mark.lensRect
        let adjusted = current.placed(in: selection)
        mark.label = mark.tool == .note ? adjusted.origin : adjusted.center
      }
      if mark.tool == .number { mark.number = state.lastNumber + 1 }
      append(mark)
      tool = .select
    case .forward, .backward:
      let indices = state.marks.indices.filter { !state.marks[$0].tool.privacy }
      let next = operation == .forward ? indices.first { $0 > index } : indices.last { $0 < index }
      if let next { state.marks.swapAt(index, next) }
    }
    commit()
  }

  func setSequence(_ number: Int) {
    guard (1...999).contains(number) else { return }
    begin()
    if var mark = chosen, mark.tool == .number {
      mark.number = number
      replace(mark)
      state.lastNumber = number
    } else { state.lastNumber = number - 1 }
    commit()
  }

  func updateStyle(_ value: CaptureStyle) {
    styles[currentTool] = value
    if var mark = chosen {
      begin()
      mark.style = value
      replace(mark)
      commit()
    }
  }

  func nudge(_ delta: CGPoint) {
    begin()
    if var mark = chosen {
      mark.move(by: delta)
      replace(mark)
    } else if !selection.isEmpty {
      crop(selection.offset(delta).placed(in: geometry.extent))
    }
    commit()
  }

  func makeMark(at point: CGPoint) -> CaptureMark {
    var mark = CaptureMark(tool: tool, style: style(for: tool), scale: scale, start: point, end: point)
    mark.number = state.lastNumber + 1
    return mark
  }
}
