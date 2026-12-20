import AppKit

// AppKit may change only the marked range while a Chinese IME is composing.
// The regular field delegate does not see every one of those edits.
final class SearchFieldEditor: NSTextView {
  var compositionChanged: (() -> Void)?
  private(set) var marking = false
  var acceptsPair: ((String) -> Bool)?
  private var pairedCommit: (text: String, end: Int)?

  private func settlePair() {
    guard let pending = pairedCommit else { return }
    pairedCommit = nil
    guard !hasMarkedText(), string == pending.text,
      selectedRange() == NSRange(location: pending.end, length: 0) else { return }
    setSelectedRange(NSRange(location: pending.end - 1, length: 0))
  }

  override func insertText(_ text: Any, replacementRange: NSRange) {
    settlePair()
    let key = (text as? NSAttributedString)?.string ?? text as? String ?? ""
    let value = string as NSString
    let range = replacementRange.location != NSNotFound ? replacementRange : hasMarkedText() ? markedRange() : selectedRange()
    guard !marking, ["(", "（", "()", "（）", ")", "）"].contains(key), range.location != NSNotFound,
          NSMaxRange(range) <= value.length else {
      super.insertText(text, replacementRange: replacementRange)
      return
    }
    if [")", "）"].contains(key) {
      if range.length == 0, range.location < value.length, acceptsPair?(string) == true,
         [")", "）"].contains(value.substring(with: NSRange(location: range.location, length: 1))) {
        setSelectedRange(NSRange(location: range.location + 1, length: 0))
      } else { super.insertText(text, replacementRange: replacementRange) }
      return
    }
    let full = key.hasPrefix("（")
    let inside = hasMarkedText() ? "" : value.substring(with: range)
    let pair = (full ? "（" : "(") + inside + (full ? "）" : ")")
    guard acceptsPair?(value.replacingCharacters(in: range, with: pair)) == true else {
      super.insertText(text, replacementRange: replacementRange)
      return
    }
    super.insertText(pair, replacementRange: range)
    if key == pair && inside.isEmpty {
      // Some Chinese input methods commit both parentheses, then send moveLeft:
      // in the same edit. Let that complete before supplying a missing caret move.
      pairedCommit = (string, range.location + pair.utf16.count)
      DispatchQueue.main.async { [weak self] in self?.settlePair() }
    } else {
      setSelectedRange(NSRange(location: range.location + 1, length: inside.utf16.count))
    }
  }

  override func deleteBackward(_ sender: Any?) {
    settlePair()
    let range = selectedRange()
    let value = string as NSString
    if !hasMarkedText(), range.length == 0, range.location > 0, range.location < value.length,
       ["(", "（"].contains(value.substring(with: NSRange(location: range.location - 1, length: 1))),
       [")", "）"].contains(value.substring(with: NSRange(location: range.location, length: 1))),
       acceptsPair?(string) == true {
      setSelectedRange(NSRange(location: range.location - 1, length: 2))
    }
    super.deleteBackward(sender)
  }

  override func setMarkedText(_ text: Any, selectedRange: NSRange, replacementRange: NSRange) {
    pairedCommit = nil
    marking = true
    super.setMarkedText(text, selectedRange: selectedRange, replacementRange: replacementRange)
    marking = false
    compositionChanged?()
  }

  override func unmarkText() {
    super.unmarkText()
    // An input method can replace the marked range in the same turn.
    DispatchQueue.main.async { [weak self] in self?.compositionChanged?() }
  }
}
