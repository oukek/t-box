import SwiftUI
import AppKit

@MainActor
func testSearchComposition(_ library: PluginLibrary) async throws {
  let launcher = LauncherController(worker: nil, library: library)
  let notes = QuickRow(id: "action:notes:create", title: "新建备忘录", detail: "", shortcut: "", pinned: false,
    icon: nil, iconVariant: nil, input: LauncherInput(name: "备忘录", search: true, prefix: nil))
  let other = QuickRow(id: "app:other", title: "另一个应用", detail: "", shortcut: "", pinned: true,
    icon: nil, iconVariant: nil, input: nil)
  let rows = [other, notes]
  launcher.update(rows)
  var calls = [String]()
  launcher.inputs.call = { method, id, term, reply in
    calls.append(method + ":" + term)
    reply(nil)
  }
  launcher.toggle()
  defer { launcher.reset() }
  guard let panel = NSApp.windows.first(where: { $0.isVisible && $0.title == "方舟快速启动" }),
        let editor = panel.firstResponder as? NSTextView,
        let field = editor.delegate as? NSTextField
  else { fatalError("Search field is not ready") }
  let results = launcher.results
  func compose(_ text: String) {
    let all = NSRange(location: 0, length: editor.string.utf16.count)
    editor.setMarkedText(text, selectedRange: NSRange(location: text.utf16.count, length: 0), replacementRange: all)
    precondition(editor.hasMarkedText() && results.composing)
  }
  compose("xjbwl")
  precondition(results.selected == notes.id)
  compose("备忘录 xiangmu")
  launcher.update(rows, revision: 1)
  precondition(!launcher.control(field, textView: editor, doCommandBy: #selector(NSResponder.insertNewline(_:))))
  try await Task.sleep(nanoseconds: 310_000_000)
  precondition(calls.isEmpty && launcher.inputs.request == nil)
  editor.insertText("备忘录 项目", replacementRange: editor.markedRange())
  try await PluginTests.wait { calls.contains("search:项目") }
  precondition(!results.composing && calls == ["preview:项目", "search:项目"], String(describing: calls))
  compose("转换 hello")
  precondition(calls.last == "cancel:" && launcher.plugins.session == nil)
  launcher.toggle()
  precondition(!panel.isVisible && !results.composing)
  launcher.toggle()
  precondition(panel.isVisible && field.stringValue.isEmpty && !editor.hasMarkedText())
  let math = QuickRow(id: "action:math:run", title: "快速计算", detail: "", shortcut: "", pinned: false,
    icon: nil, iconVariant: nil, input: LauncherInput(name: "计算器", search: false, prefix: "=", panel: true,
      pattern: "^[0-9+*()（）-]+$"))
  launcher.update([notes, math])
  func insert(_ text: String) { editor.insertText(text, replacementRange: NSRange(location: NSNotFound, length: 0)) }
  // macOS Chinese IMEs can commit a pair AND move the caret back themselves.
  insert("（）")
  editor.moveLeft(nil)
  try await Task.sleep(nanoseconds: 25_000_000)
  precondition(editor.string == "（）" && editor.selectedRange().location == 1)
  insert("3")
  precondition(editor.string == "（3）")
  editor.setSelectedRange(NSRange(location: 0, length: editor.string.utf16.count))
  insert("5+")
  insert("（）")
  try await Task.sleep(nanoseconds: 25_000_000)
  precondition(editor.string == "5+（）" && editor.selectedRange().location == 3)
  editor.moveLeft(nil)
  precondition(editor.selectedRange().location == 2)
  editor.setSelectedRange(NSRange(location: 0, length: editor.string.utf16.count))
  insert("1+")
  insert("()")
  insert("2")
  precondition(editor.string == "1+(2)")
  editor.setSelectedRange(NSRange(location: 0, length: editor.string.utf16.count))
  editor.deleteBackward(nil)
  insert("（")
  precondition(editor.string == "（）" && editor.selectedRange().location == 1)
  insert("(")
  precondition(editor.string == "（()）" && editor.selectedRange().location == 2)
  editor.deleteBackward(nil)
  precondition(editor.string == "（）" && editor.selectedRange().location == 1)
  insert("2+3")
  insert(")")
  precondition(editor.string == "（2+3）" && editor.selectedRange().location == 5)
  precondition(calls.last == "panel:（2+3）")
  editor.setSelectedRange(NSRange(location: 1, length: 3))
  insert("(")
  precondition(editor.string == "（(2+3)）" && editor.selectedRange() == NSRange(location: 2, length: 3))
  editor.setSelectedRange(NSRange(location: 0, length: editor.string.utf16.count))
  insert("备忘录 ")
  insert("（")
  precondition(editor.string == "备忘录 （")
  if CaptureShortcut.supported {
    let duplicate = QuickRow(id: "app:unrelated", title: "截图", detail: "", shortcut: "", pinned: true,
      icon: nil, iconVariant: nil, input: nil, previewId: "competing")
    launcher.nativeTools = CaptureShortcut.items(recoverable: false)
    launcher.update([duplicate])
    editor.setSelectedRange(NSRange(location: 0, length: editor.string.utf16.count))
    insert("截图")
    precondition(results.selected == CaptureShortcut.screenshot.rawValue)
    var launched = false
    launcher.choose = { id in
      precondition(id == "capture" && !panel.isVisible && launcher.windowID > 0)
      launched = true
    }
    precondition(launcher.control(field, textView: editor, doCommandBy: #selector(NSResponder.insertNewline(_:))))
    precondition(launched)
    print("Screenshot beats a same-named app and dispatches only after hiding the launcher")
  }
  print("IME composition, confirmed dispatch, dismissal and scoped Chinese/Western paired edits passed")
}
