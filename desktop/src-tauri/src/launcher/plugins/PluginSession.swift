import AppKit
import Combine
import UniformTypeIdentifiers

@available(macOS 12, *)
@MainActor
final class PluginSession: ObservableObject {
  let plugin: InstalledPlugin
  let keyword: String
  let development: PluginDevelopment?
  private let developmentRevision: Int?
  @Published private(set) var output: PluginOutput?
  @Published private(set) var busy = false
  @Published var fields = [String: String]()
  @Published var error = ""
  @Published var revision = 0
  private var input: PluginInput
  private let library: PluginLibrary
  private let scope: UUID
  private let runner: PluginRunner
  private var pending: Task<Void, Never>?
  private var picker: NSOpenPanel?
  private var active = true
  private var waitingForReturn: Bool?
  @Published private(set) var missingPermission: PluginPermission?
  var permissions: (() -> Void)?
  weak var window: NSWindow?
  var resized: (() -> Void)?
  var finish: ((PluginAction.Kind, String) -> Void)?
  var actions: [PluginAction] { output?.actions ?? [] }
  @Published private(set) var networkRequest: (id: String, url: URL)?
  @Published private(set) var pageButtons = Set<String>()
  func renderedPage(buttons: [String], height: CGFloat) {
    pageButtons = Set(buttons)
    measure(height)
    resized?()
  }

  var primaryID: String? { output?.primary ?? actions.first?.id }
  var footerActions: [PluginAction] {
    let inline = output?.view.kind == .html ? pageButtons : output?.view.buttonIDs ?? []
    return actions.filter { $0.id == primaryID || $0.id == output?.alternate || !inline.contains($0.id) }
  }
  private var contentHeight: CGFloat = 170
  var preferredHeight: CGFloat {
    let controls: CGFloat = footerActions.isEmpty ? 0 : 53
    let prompt: CGFloat = networkRequest == nil ? 0 : 54
    return max(238, 153 + controls + contentHeight + (error.isEmpty ? 0 : 40) + prompt)
  }
  func measure(_ height: CGFloat) {
    guard active, height.isFinite, height > 0 else { return }
    let next = min(400, ceil(height))
    guard abs(contentHeight - next) > 1 else { return }
    contentHeight = next
    resized?()
  }

  init(_ plugin: InstalledPlugin, query: String, library: PluginLibrary, runner: PluginRunner, keyword: String? = nil,
       development: PluginDevelopment? = nil) {
    self.development = development
    developmentRevision = development?.revision
    self.keyword = keyword ?? plugin.manifest.keyword
    self.plugin = plugin
    self.library = library
    self.scope = library.scope
    self.runner = runner
    input = PluginInput(query: query, permissions: plugin.granted.map(\.rawValue).sorted())
  }

  private var permitted: Bool {
    guard active, library.scope == scope else { return false }
    if let development {
      return library.development === development && !development.stopped && development.revision == developmentRevision
        && development.buildError == nil && development.plugin.granted == plugin.granted
    }
    guard library.development?.plugin.id != plugin.id, let current = library.plugin(plugin.id) else { return false }
    return current.enabled && current.granted == plugin.granted && current.package.code == plugin.package.code
  }

  func cancel() {
    guard active else { return }
    active = false
    networkRequest = nil
    waitingForReturn = nil
    pending?.cancel()
    runner.cancel()
    picker?.cancel(nil)
    fields.removeAll()
    output = nil
    input = PluginInput(query: "")
  }

  func submit(alternate: Bool = false) {
    guard permitted else { return }
    if busy && output == nil { waitingForReturn = alternate }
    else if let id = alternate ? output?.alternate : primaryID { invoke(id) }
  }

  func start() {
    if development?.buildError != nil {
      fail("开发构建已暂停，修复后会自动刷新。详情请查看调试控制台。")
      return
    }
    guard permitted, !busy else { return }
    guard input.query.count <= 4096, input.query.utf8.count <= 16384 else {
      development?.clearConsole()
      fail("输入过长，最多 4096 个字符")
      return
    }
    error = ""
    missingPermission = nil
    busy = true
    pending = Task { [weak self] in
      try? await Task.sleep(nanoseconds: 110_000_000)
      if !Task.isCancelled { self?.run() }
    }
  }

  private func run(action: String = "", data: String? = nil) {
    guard permitted else { return }
    busy = true
    error = ""
    input.fields = fields
    input.action = action
    input.data = data
    input.storage = development?.preferences ?? library.storage(plugin.id)
    let started = DispatchTime.now().uptimeNanoseconds
    var trace: PluginWorkerTrace?
    let diagnostic: ((PluginWorkerTrace) -> Void)? = development == nil ? nil : { trace = $0 }
    runner.invoke(runtime: plugin.manifest.runtime, code: plugin.package.code, input: input, diagnostic: diagnostic) { [weak self] reply in
      guard let self, self.permitted else { return }
      self.busy = false
      let ms = (DispatchTime.now().uptimeNanoseconds - started) / 1_000_000
      self.development?.record(PluginDebugRun(input: self.input, trace: trace, durationMS: ms))
      do {
        let response = try reply.get()
        let values = try response.validatedFields(allowed: self.plugin.granted)
        if let storage = response.storage {
          guard !action.isEmpty else { throw LauncherPluginError.message("需要用户操作后才能保存插件偏好") }
          if let development = self.development { try development.store(storage) }
          else { try self.library.store(storage, for: self.plugin.id) }
        }
        self.input.state = response.state ?? [:]
        self.fields = values
        self.pageButtons = []
        self.output = response
        self.revision += 1
        if self.development == nil { self.library.record(self.plugin.id, "最近运行成功 · \(ms) ms") }
        if let alternate = self.waitingForReturn {
          self.waitingForReturn = nil
          self.submit(alternate: alternate)
        }
      } catch {
        self.fail(error.localizedDescription)
      }
      self.resized?()
    }
  }

  func fail(_ message: String) {
    guard active else { return }
    error = message
    waitingForReturn = nil
    busy = false
    if let development {
      if development.buildError == nil, development.revision == developmentRevision {
        var report = development.run ?? PluginDebugRun(input: input, trace: nil, durationMS: 0)
        report.issue = message
        development.record(report)
      }
    } else { library.record(plugin.id, message) }
    resized?()
  }

  func invoke(_ id: String, values: [String: String]? = nil) {
    guard !busy, networkRequest == nil, permitted, let action = actions.first(where: { $0.id == id }) else { return }
    missingPermission = nil
    if let permission = action.permission, !plugin.granted.contains(permission) {
      if plugin.manifest.grants.contains(permission) {
        missingPermission = permission
        fail("未授权 · " + permission.label)
      } else {
        fail("插件没有声明所需权限，请更新插件")
      }
      return
    }
    let submitted = values ?? fields
    guard submitted.count <= 12, submitted.allSatisfy({ !$0.key.isEmpty && $0.key.count <= 40 && $0.value.utf8.count <= 8192 }) else {
      fail("输入字段过多或过长")
      return
    }
    fields = submitted
    let value = action.value ?? ""
    switch action.type {
    case .callback: run(action: id)
    case .copy:
      guard !value.isEmpty else { fail("暂无可复制的内容"); return }
      NSPasteboard.general.clearContents()
      guard NSPasteboard.general.setString(value, forType: .string) else { fail("未能写入剪贴板"); return }
      finish?(.close, "")
    case .fill, .close, .open: finish?(action.type, value)
    case .file: pickText(action: id)
    case .get:
      guard let url = PluginNetwork.allowed(value, domains: plugin.manifest.domains ?? []) else {
        fail("此地址不在允许访问的 HTTPS 域名中")
        return
      }
      error = ""
      networkRequest = (id, url)
      resized?()
    }
  }

  func decideNetwork(allow: Bool) {
    guard let request = networkRequest, permitted, plugin.granted.contains(.network) else { return }
    networkRequest = nil
    resized?()
    guard allow else { return }
    busy = true
    pending = Task { [weak self] in
      do {
        let text = try await PluginNetwork().get(request.url)
        if !Task.isCancelled { self?.run(action: request.id, data: text) }
      } catch {
        if !Task.isCancelled { self?.fail("网络请求失败，请检查地址和网络后重试") }
      }
    }
  }

  private func pickText(action: String) {
    guard let window else { return }
    let dialog = NSOpenPanel()
    dialog.allowedContentTypes = [.plainText, .json, .commaSeparatedText]
    dialog.canChooseDirectories = false
    dialog.allowsMultipleSelection = false
    dialog.message = "仅将所选文件的文本内容交给「" + plugin.manifest.name + "」，最多 32 KB。"
    picker = dialog
    busy = true
    dialog.beginSheetModal(for: window) { [weak self] result in
      guard let self, self.permitted else { return }
      self.busy = false
      self.picker = nil
      guard result == .OK, let url = dialog.url else { return }
      guard let stream = try? FileHandle(forReadingFrom: url) else { self.fail("无法读取所选文件"); return }
      defer { try? stream.close() }
      guard let data = try? stream.read(upToCount: 32769), data.count <= 32768,
            let text = String(data: data, encoding: .utf8) else {
        self.fail("请选择不超过 32 KB 的 UTF-8 文本文件")
        return
      }
      self.run(action: action, data: text)
    }
  }

  var page: String {
    let html = output?.view.text ?? ""
    let raw = html.isEmpty ? (plugin.package.html ?? "") : html
    return PluginPage.template(raw, state: input.state.merging(["query": input.query]) { _, query in query })
  }
}
