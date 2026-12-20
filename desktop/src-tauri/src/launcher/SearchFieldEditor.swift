import AppKit
import Carbon

// AppKit may change only the marked range while a Chinese IME is composing.
// The regular field delegate does not see every one of those edits.
final class SearchFieldEditor: NSTextView {
  var compositionChanged: (() -> Void)?
  private(set) var marking = false
  var acceptsPair: ((String) -> Bool)?
  private var pairedCommit: (text: String, end: Int)?
  // Multiple commits can precede their IME-generated arrows. A digit typed
  // in between must not make a delayed arrow move back over that digit.
  private var pendingInputMoves: [TimeInterval] = []

  // An IME can post a separate arrow keystroke *after* the next run-loop turn.
  // Hardware arrows and keys from other apps must still navigate normally.
  private static func fromInputMethod(_ event: NSEvent) -> Bool {
    guard let pid = event.cgEvent?.getIntegerValueField(.eventSourceUnixProcessID),
          pid > 0, let process = pid_t(exactly: pid), process != getpid(),
          let sender = NSRunningApplication(processIdentifier: process)?.bundleIdentifier,
          let source = TISCopyCurrentKeyboardInputSource()?.takeRetainedValue(),
          let bundle = TISGetInputSourceProperty(source, kTISPropertyBundleID) else { return false }
    return sender == Unmanaged<CFString>.fromOpaque(bundle).takeUnretainedValue() as String
  }

  override func keyDown(with event: NSEvent) {
    settlePair()
    if !pendingInputMoves.isEmpty, event.keyCode == kVK_LeftArrow, !event.isARepeat,
       event.modifierFlags.intersection([.shift, .option, .command, .control]).isEmpty,
       !hasMarkedText(), Self.fromInputMethod(event) {
      discardExpiredMoves()
      if !pendingInputMoves.isEmpty {
        pendingInputMoves.removeFirst()
        return
      }
    }
    super.keyDown(with: event)
  }

  private func discardExpiredMoves() {
    let now = ProcessInfo.processInfo.systemUptime
    pendingInputMoves.removeAll { $0 < now }
  }

  override func resignFirstResponder() -> Bool {
    pairedCommit = nil
    pendingInputMoves.removeAll()
    return super.resignFirstResponder()
  }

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
    let inner = NSRange(location: range.location + 1, length: inside.utf16.count)
    if key.utf16.count == 2 {
      discardExpiredMoves()
      pendingInputMoves.append(ProcessInfo.processInfo.systemUptime + 0.75)
    }
    if key == pair && inside.isEmpty {
      // Some Chinese input methods commit both parentheses, then send moveLeft:
      // in the same edit. Let that complete before supplying a missing caret move.
      pairedCommit = (string, range.location + pair.utf16.count)
      DispatchQueue.main.async { [weak self] in self?.settlePair() }
    } else {
      setSelectedRange(inner)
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
    pendingInputMoves.removeAll()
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
