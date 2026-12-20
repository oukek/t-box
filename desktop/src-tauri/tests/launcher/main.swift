import AppKit

func entry(_ title: String, _ id: String, pinned: Bool = false) -> LauncherItem {
  LauncherItem(id: id, title: title, subtitle: "方舟应用", target: .workspace(id), pinned: pinned)
}

let examples = [
  entry("Visual Studio Code", "code"),
  entry("备忘录", "notes", pinned: true),
  entry("快捷计算", "quick"),
  entry("计算器", "calc"),
  entry("日历", "calendar"),
]
func search(_ query: String, recent: [String] = []) -> [String] {
  LauncherItem.search(query, in: examples, recent: recent).map(\.id)
}
precondition(search("").first == "notes")
precondition(search("", recent: ["calendar"]).first == "calendar")
precondition(search("vsc") == ["code"])
precondition(search("ViSuAl STUDIO").first == "code")
precondition(search("ji suan qi").first == "calc")
precondition(search("kjjs").first == "quick")
precondition(search("计算").first == "calc")
precondition(search("备忘录").first == "notes")
precondition(search("!!!!").isEmpty)
precondition(search("no such application").isEmpty)
if CaptureShortcut.supported {
  let native = CaptureShortcut.items(recoverable: false)
  precondition(!native.contains { $0.id == CaptureShortcut.recover.rawValue })
  precondition(CaptureShortcut.commands.filter { $0["defaultKey"] as? String == "Ctrl+Cmd+X" }.count == 1)
  for (term, tool) in [("截图", CaptureShortcut.screenshot), ("MP4", .record), ("取色", .color),
                       ("OCR", .text), ("二维码", .qr), ("长图", .scroll), ("录屏恢复", .recover)] {
    precondition(CaptureShortcut.reserved(term))
    let list = CaptureShortcut.items(recoverable: true)
    precondition(LauncherItem.search(term, in: list, recent: []).first?.id == tool.rawValue)
  }
  print("Capture tools, default shortcut, search aliases and conditional recovery entry passed")
}
let localized = LauncherItem(id: "local", title: "Calculator", subtitle: "本机应用",
  target: .workspace("local"), aliases: ["计算器"])
for alias in ["jisuanqi", "jsq", "计算器", "calculator"] {
  precondition(LauncherItem.search(alias, in: [localized], recent: []).first?.id == localized.id)
}
precondition(LocalApplications.identifier(at: URL(fileURLWithPath: "/tmp/Missing.app")) == nil)
precondition(LocalApplications.identifier(at: URL(string: "https://example.org/Applications/Test.app")!) == nil)
let start = Date()
let local = LocalApplications.scan()
precondition(Set(local.map(\.id)).count == local.count)
for (name, path, id) in [
  ("safari", "/Applications/Safari.app", "com.apple.Safari"),
  ("finder", "/System/Library/CoreServices/Finder.app", "com.apple.finder"),
  ("calculator", "/System/Applications/Calculator.app", "com.apple.calculator"),
] where FileManager.default.fileExists(atPath: path) {
  precondition(LocalApplications.identifier(at: URL(fileURLWithPath: path)) == id)
  let found = LauncherItem.search(name, in: local, recent: []).first { $0.id == "mac:" + id }
  guard let found, case .application(let url, let bundleID) = found.target,
        LocalApplications.identifier(at: url) == bundleID else { fatalError("Missing local application: " + name) }
}
print("Launcher catalog passed. Local applications:", local.count, "scan (ms):", Int(-start.timeIntervalSinceNow * 1000))

if #available(macOS 12, *) {
  MainActor.assumeIsolated {
    let results = LauncherResults()
    results.replace(examples, preserve: false)
    results.move(-1)
    precondition(results.selected == "calendar")
    results.move(1)
    precondition(results.selected == "code")
    results.replace(Array(examples.reversed()), preserve: true)
    precondition(results.selected == "code")
    results.replace([examples[2]], preserve: true)
    precondition(results.selected == "quick")
    results.clear()
    results.move(1)
    precondition(results.selected == nil && results.items.isEmpty)
  }
}

let providers = [
  LauncherItem(id: "action:notes:create", title: "新建备忘录", subtitle: "", target: .workspace("notes"),
    input: LauncherInput(name: "备忘录", search: true, prefix: nil)),
  LauncherItem(id: "action:calculator:calculate", title: "快捷计算", subtitle: "", target: .workspace("calculator"),
    input: LauncherInput(name: "计算器", search: false, prefix: "=")),
]
func request(_ text: String) -> LauncherRequest? {
  if case .unique(let match) = LauncherRequest.resolve(text, in: providers) { return match }
  return nil
}
precondition(request("备忘录") == nil)
precondition(request("备忘录2026 计划") == nil)
precondition(request("Safari 工作") == nil)
precondition(request(" 备忘录  项目 计划 ") == .init(id: "action:notes:create", term: "项目 计划", search: true, symbolic: false))
precondition(request("NoTes 项目")?.search == true)
precondition(request("新建备忘录 项目")?.search == false)
precondition(request("新建备忘录 ")?.term == "")
precondition(request("= 18*3") == .init(id: "action:calculator:calculate", term: "18*3", search: false, symbolic: true))
precondition(request("计算器 15")?.search == false)
let duplicate = LauncherItem(id: "action:memo:create", title: "新建备忘录", subtitle: "", target: .workspace("memo"),
  input: LauncherInput(name: "备忘录", search: true, prefix: nil))
let collision = LauncherRequest.Match.ambiguous(["memo", "notes"])
precondition(LauncherRequest.resolve("备忘录 项目", in: providers + [duplicate]) == collision)
precondition(LauncherRequest.resolve("新建备忘录 私人", in: [duplicate] + providers) == collision)
precondition(LauncherRequest.resolve("notes 项目", in: [duplicate] + providers) ==
  .unique(.init(id: "action:notes:create", term: "项目", search: true, symbolic: false)))
let named = LauncherItem(id: "action:other:add", title: "New memo", subtitle: "", target: .workspace("other"),
  input: LauncherInput(name: "Other app", search: true, prefix: nil))
precondition(LauncherRequest.resolve("new memo 记一下", in: [named]) ==
  .unique(.init(id: named.id, term: "记一下", search: false, symbolic: false)))
print("Launcher keyboard selection and explicit input dispatch passed")
