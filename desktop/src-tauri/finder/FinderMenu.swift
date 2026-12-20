import FinderSync
import AppKit

/// Finder sends back NSMenuItem tags, not the representedObject. Resolve the
/// current selection again in the action instead of storing stale file URLs.
enum FinderMenu {
  private enum Tag: Int { case archive = 1, extract, image, cut, pasteHere, pasteInto, createHere, createInto, settings }

  static func make(kind: FIMenuKind, selected: [URL], target: URL?, formats: [String],
                   owner: AnyObject, action: Selector) -> NSMenu? {
    let menu = NSMenu(title: "方舟")
    func add(_ title: String, _ tag: Tag, _ symbol: String? = nil, to parent: NSMenu? = nil) {
      let item = NSMenuItem(title: title, action: action, keyEquivalent: "")
      item.target = owner
      item.tag = tag.rawValue
      if let symbol { item.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil) }
      (parent ?? menu).addItem(item)
    }
    let here = kind == .contextualMenuForContainer || kind == .contextualMenuForSidebar
    if kind == .toolbarItemMenu { add("方舟 · 访达右键设置…", .settings, "gearshape"); return menu }
    guard here || kind == .contextualMenuForItems else { return nil }
    let single = selected.count == 1 && !here ? selected.first : nil
    let isFolder = single.map { url in
      url.hasDirectoryPath || (try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true
    } ?? false
    let folder = here ? target : isFolder ? single : nil
    if !here, !selected.isEmpty, selected.count <= 1024, selected.allSatisfy({ $0.isFileURL && $0.path != "/" }) {
      if let single, !isFolder, single.pathExtension.lowercased() == "zip" {
        add("解压到同名文件夹", .extract, "archivebox")
      }
      if !isFolder && selected.count <= 100 && selected.allSatisfy(FinderRequest.supportsImage) {
        add("压缩图片", .image, "photo")
      }
      add("压缩为干净 ZIP", .archive, "doc.zipper")
      add("剪切", .cut, "scissors")
    }
    if let folder, folder.isFileURL {
      let create = NSMenuItem(title: "新建文件", action: nil, keyEquivalent: "")
      create.image = NSImage(systemSymbolName: "doc.badge.plus", accessibilityDescription: nil)
      let submenu = NSMenu(title: "新建文件")
      for suffix in formats { add("." + suffix, here ? .createHere : .createInto, to: submenu) }
      submenu.addItem(.separator())
      add("管理后缀…", .settings, "gearshape", to: submenu)
      create.submenu = submenu
      menu.addItem(create)
      add(here ? "粘贴到这里" : "粘贴到此文件夹", here ? .pasteHere : .pasteInto, "doc.on.clipboard")
    }
    return menu.items.isEmpty ? nil : menu
  }

  static func request(_ item: NSMenuItem, selected: [URL], target: URL?) -> FinderRequest? {
    guard let tag = Tag(rawValue: item.tag) else { return nil }
    let request: FinderRequest
    switch tag {
    case .archive: request = FinderRequest(.archive, selected)
    case .extract: request = FinderRequest(.extract, selected)
    case .image: request = FinderRequest(.image, selected)
    case .cut: request = FinderRequest(.cut, selected)
    case .pasteHere, .createHere, .pasteInto, .createInto:
      let here = tag == .pasteHere || tag == .createHere
      guard let url = here ? target : selected.count == 1 ? selected.first : nil else { return nil }
      let create = tag == .createHere || tag == .createInto
      request = FinderRequest(create ? .create : .paste, [url], suffix: create ? String(item.title.dropFirst()) : nil)
    case .settings: request = FinderRequest(.settings)
    }
    return request.valid() ? request : nil
  }
}
