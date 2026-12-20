import AppKit
import Carbon

/// Opt-in. Use AppKit's event loop and the active input method. Calling
/// insertText directly cannot reproduce a separate key posted by the IME.
@main
struct LauncherInputMethodTests {
  private struct Failure: Error, CustomStringConvertible {
    let description: String
    init(_ message: String) { description = message }
  }

  @MainActor static func main() {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    Task { @MainActor in
      do { try await exercise(); exit(0) }
      catch { print("Input method test failed:", error); exit(1) }
    }
    app.run()
  }

  @MainActor private static func exercise() async throws {
    let work = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
    let data = try Data(contentsOf: work.appendingPathComponent("menu-fixture.json"))
    guard let fixture = try JSONSerialization.jsonObject(with: data) as? [String: Any],
      let raw = fixture["input"], let formulas = fixture["formulas"] as? [String: Any] else { throw Failure("Invalid fixture") }
    let input = try JSONDecoder().decode(LauncherInput.self, from: JSONSerialization.data(withJSONObject: raw))
    let suite = "cn.tboxos.ime.tests." + UUID().uuidString
    let defaults = UserDefaults(suiteName: suite)!
    let library = PluginLibrary(base: work, defaults: defaults)
    library.select(owner: "test:ime")
    let launcher = LauncherController(worker: nil, library: library)
    defer { launcher.reset(); defaults.removePersistentDomain(forName: suite) }
    launcher.update([QuickRow(id: "action:calculator:quick", title: "快速计算", detail: "", shortcut: "",
      pinned: false, icon: nil, iconVariant: nil, input: input)])
    launcher.inputs.call = { method, _, term, reply in reply(method == "panel" ? formulas[term] : nil) }
    launcher.toggle()
    try await Task.sleep(nanoseconds: 350_000_000)
    guard let panel = NSApp.windows.first(where: { $0.isVisible && $0.title == "方舟快速启动" }),
      let editor = panel.firstResponder as? SearchFieldEditor else { throw Failure("Search field is not ready") }
    print("Testing input source", editor.inputContext?.selectedKeyboardInputSource ?? "unknown")

    func key(_ code: Int, shift: Bool = false) throws {
      guard panel.isKeyWindow, panel.firstResponder === editor, !editor.hasMarkedText() else {
        throw Failure("Search field lost focus or has an active composition")
      }
      for down in [true, false] {
        guard let event = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(code), keyDown: down) else {
          throw Failure("Could not create test event")
        }
        event.flags = shift ? .maskShift : []
        event.postToPid(getpid())
      }
    }
    func reset(_ prefix: String) {
      editor.insertText(prefix, replacementRange: NSRange(location: 0, length: editor.string.utf16.count))
    }
    func check(_ expected: String, _ caret: Int) async throws {
      // Allow the IME's separate arrow to arrive even after the first good selection.
      try await Task.sleep(nanoseconds: 250_000_000)
      guard editor.string == expected, editor.selectedRange() == NSRange(location: caret, length: 0),
        launcher.results.application?.request?.term == expected, launcher.results.application?.content != nil else {
        throw Failure("Expected \(expected) at \(caret), got range \(editor.selectedRange()). Use Chinese punctuation and keep the launcher focused.")
      }
    }

    try key(kVK_ANSI_9, shift: true)
    try await check("（）", 1)
    try key(kVK_ANSI_4)
    try await check("（4）", 2)
    try key(kVK_LeftArrow)
    try await check("（4）", 1)
    try key(kVK_RightArrow)
    try await check("（4）", 2)
    try key(kVK_ANSI_9, shift: true)
    try await check("（4（））", 3)
    try key(kVK_Delete)
    try await check("（4）", 2)
    reset("5+")
    try key(kVK_ANSI_9, shift: true)
    try await check("5+（）", 3)
    try key(kVK_LeftArrow)
    try await check("5+（）", 2)
    for delay: UInt64 in [50, 15, 5, 0] {
      reset("3+")
      try key(kVK_ANSI_9, shift: true)
      if delay > 0 { try await Task.sleep(nanoseconds: delay * 1_000_000) }
      try key(kVK_ANSI_4)
      try await check("3+（4）", 4)
    }
    reset("9+")
    try key(kVK_ANSI_9, shift: true)
    try key(kVK_ANSI_9, shift: true)
    try await check("9+（（））", 4)
    print("13 IME checks passed · calculator rendering, Chinese pairs, manual arrows, nested edits, deletion and rapid input")
  }
}
