import AppKit

/// Use the macOS input manager for marked text and candidate selection. The
/// Enter that confirms a Chinese candidate must never fall through to Copy.
@available(macOS 12, *)
@MainActor
final class AnnotationInput: NSTextView {
  private let storage = NSTextStorage()
  var finish: ((Bool) -> Void)?
  var multiline = false
  var textChanged: ((String) -> Void)?

  init(frame: CGRect, color: NSColor, font: NSFont) {
    let manager = NSLayoutManager()
    let container = NSTextContainer(size: NSSize(width: frame.width, height: .greatestFiniteMagnitude))
    storage.addLayoutManager(manager)
    manager.addTextContainer(container)
    super.init(frame: frame, textContainer: container)
    isRichText = false
    drawsBackground = false
    textColor = color
    insertionPointColor = color
    self.font = font
    isAutomaticQuoteSubstitutionEnabled = false
    isAutomaticDashSubstitutionEnabled = false
    isAutomaticSpellingCorrectionEnabled = false
    isAutomaticTextReplacementEnabled = false
    isContinuousSpellCheckingEnabled = false
    allowsUndo = true
    isHorizontallyResizable = false
    isVerticallyResizable = true
    textContainer?.widthTracksTextView = true
    textContainer?.lineFragmentPadding = 0
    textContainerInset = NSSize(width: 8, height: 6)
  }
  required init?(coder: NSCoder) { fatalError() }

  override func didChangeText() {
    super.didChangeText()
    textChanged?(string)
  }

  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    guard !hasMarkedText(), event.modifierFlags.contains(.command) else { return super.performKeyEquivalent(with: event) }
    switch event.charactersIgnoringModifiers?.lowercased() {
    case "a": selectAll(nil)
    case "x": cut(nil)
    case "c": copy(nil)
    case "v": pasteAsPlainText(nil)
    case "z":
      if event.modifierFlags.contains(.shift) { undoManager?.redo() } else { undoManager?.undo() }
    default:
      if multiline && [36, 76].contains(event.keyCode) { finish?(true) }
      else { return super.performKeyEquivalent(with: event) }
    }
    return true
  }

  override func keyDown(with event: NSEvent) {
    if hasMarkedText() { super.keyDown(with: event); return }
    if event.keyCode == 53 { finish?(false); return }
    if [36, 76].contains(event.keyCode), !multiline {
      if event.modifierFlags.contains(.shift) { insertNewlineIgnoringFieldEditor(nil) }
      else if !event.isARepeat { finish?(true) }
      return
    }
    super.keyDown(with: event)
  }
}
