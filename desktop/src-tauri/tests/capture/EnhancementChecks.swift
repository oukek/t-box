import AppKit
import CryptoKit
import Vision

func checkEnhancements(_ folder: URL?) throws {
  let image = testImage(900, 560) { ctx in
    ctx.setFillColor(NSColor.white.cgColor)
    ctx.fill(CGRect(x: 0, y: 0, width: 900, height: 560))
    ctx.setFillColor(CaptureColor(0x183656).color.cgColor)
    ctx.fill(CGRect(x: 0, y: 0, width: 210, height: 560))
    ctx.setFillColor(CaptureColor(0x6fcabc).color.cgColor)
    ctx.fill(CGRect(x: 32, y: 163, width: 125, height: 54))
  }
  let start = Date()
  let regions = SmartSelection.analyze(image)!.regions(at: CGPoint(x: 68, y: 189), in: image.extent)
  precondition(regions.first == CGRect(x: 32, y: 163, width: 125, height: 54))
  precondition(regions.contains(CGRect(x: 0, y: 0, width: 210, height: 560)))
  print("selection · button and sidebar from a 900 × 560 bitmap in \(Int(Date().timeIntervalSince(start) * 1000)) ms")
  let doc = CaptureDocument(image, screen: image.extent)
  precondition(!doc.applySize(width: 901, height: 2, lock: true))
  precondition(doc.applySize(width: 480, height: 270, lock: true))
  precondition(doc.ratio == SelectionRatio(16, 9))
  for handle in ResizeHandle.allCases {
    let next = doc.ratio!.resize(doc.selection, handle: handle, to: CGPoint(x: 310, y: 148), in: image.extent)
    precondition(next.size.width > 0 && image.extent.contains(next) && next.width * 9 == next.height * 16)
  }
  doc.selectArea(image.extent)
  precondition(doc.ratio == nil)
  doc.undo()
  precondition(doc.ratio == SelectionRatio(16, 9))
  doc.undo(redo: true)
  doc.use(.pen)
  let stroke = EditingGesture(at: CGPoint(x: 100, y: 110), document: doc, pan: false)
  stroke.update(CGPoint(x: 142, y: 171), shift: false, space: false)
  _ = stroke.finish(at: CGPoint(x: 350, y: 108), shift: true)
  precondition(doc.chosen?.points.count == 1 && doc.chosen?.points.last?.y == 110)
  doc.edit(.duplicate)
  precondition(doc.marks.count == 2 && doc.marks[1].id != doc.marks[0].id && doc.marks[1].start != doc.marks[0].start)
  let id = doc.selected!
  doc.edit(.backward)
  precondition(doc.marks.first?.id == id)
  doc.edit(.forward)
  precondition(doc.marks.last?.id == id)
  doc.undo()
  precondition(doc.marks.first?.id == id)
  doc.use(.number)
  doc.setSequence(7)
  _ = EditingGesture(at: CGPoint(x: 500, y: 399), document: doc, pan: false).finish(at: CGPoint(x: 500, y: 399), shift: false)
  precondition(doc.chosen?.number == 7)
  doc.edit(.duplicate)
  precondition(doc.chosen?.number == 8)
  let page = RecognizedPage(blocks: [
    RecognizedBlock(text: "138 0000 0000", rect: CGRect(x: 22, y: 163, width: 140, height: 46)),
    RecognizedBlock(text: "demo@example.org", rect: CGRect(x: 410, y: 165, width: 188, height: 28)),
    RecognizedBlock(text: "11010119900101001X", rect: CGRect(x: 28, y: 263, width: 252, height: 34)),
  ] + ["6222", "0000", "0000", "1234"].enumerated().map { i, text in
    RecognizedBlock(text: text, rect: CGRect(x: 45 + i * 74, y: 342, width: 67, height: 26))
  })
  let marked = page.sensitive
  precondition(marked.map(\.kind) == [.phone, .email, .identity, .bank])
  precondition(marked.last!.rect.maxX >= 334)
  precondition(SensitiveRegion.classify("２０２６年１２月２０日") == nil)
  precondition(SensitiveRegion.classify("电话：＋８６ １３８－００００－００００") == .phone)
  doc.redact(marked)
  precondition(doc.privacy.count == 4)
  doc.selected = doc.privacy[0].id
  doc.edit(.duplicate)
  precondition(doc.privacy.count == 4)
  let safe = MarkupRenderer.flatten(image, state: doc.state)!
  let check = CGPoint(x: 75, y: 189)
  precondition(safe.pixel(at: check) == CaptureStyle.initial(.cover).color)
  doc.undo()
  precondition(doc.privacy.isEmpty)
  doc.undo(redo: true)
  precondition(doc.privacy.count == 4)
  let second = testImage(200, 280) { ctx in
    ctx.setFillColor(CaptureColor(0xc8584a).color.cgColor)
    ctx.fill(CGRect(x: 0, y: 0, width: 100, height: 170))
  }
  var orientation = ImageOrientation()
  orientation.rotate()
  let rotated = orientation.render(second)!
  precondition(rotated.width == second.height && rotated.pixel(at: CGPoint(x: 260, y: 26))?.rgb == 0xc8584a)
  orientation.flip(vertical: false)
  precondition(orientation.render(second)?.pixel(at: CGPoint(x: 22, y: 32))?.rgb == 0xc8584a)
  orientation.flip(vertical: true)
  precondition(orientation.render(second)?.pixel(at: CGPoint(x: 22, y: 174))?.rgb == 0xc8584a)
  let items = [CompositionItem(image: safe, name: "已遮挡"), CompositionItem(image: second, name: "透明图")]
  var options = ImageComposition(gap: 8, padding: 24, radius: 10)
  var plan = try options.plan(items)
  precondition(plan.size == CGSize(width: 948, height: 896))
  precondition(plan.frames[1].origin == CGPoint(x: 374, y: 592))
  let styled = try options.render(items)
  precondition(styled.pixel(at: check.adding(plan.frames[0].origin)) == CaptureStyle.initial(.cover).color)
  precondition(styled.pixel(at: CGPoint(x: 385, y: 630))?.rgb == 0xc8584a)
  precondition(styled.pixel(at: CGPoint(x: 500, y: 805))?.rgb == 0xffffff)
  options.layout = .horizontal
  options.alignment = .end
  plan = try options.plan(items)
  precondition(plan.size == CGSize(width: 1156, height: 608) && plan.frames[1].origin == CGPoint(x: 932, y: 304))
  options.layout = .grid
  plan = try options.plan(items + items)
  precondition(plan.frames[3].origin == CGPoint(x: 932, y: 872))
  let tooMany = Array(repeating: items[0], count: 17)
  precondition((try? options.plan(tooMany)) == nil)
  let preview = try ImageComposition.framed.render(items, previewLimit: 420)
  precondition(max(preview.width, preview.height) == 420)
  for format in CaptureImageFormat.available {
    guard let data = format.encode(styled), let reopened = CaptureImage.decode(data) else { throw CaptureFailure("转码失败 " + format.rawValue) }
    precondition(reopened.extent == styled.extent)
    let actual = reopened.pixel(at: CGPoint(x: 32, y: 6))!.rgb
    precondition(actual & 0xff > 238)
    if let folder { try data.write(to: folder.appendingPathComponent("roundtrip." + format.rawValue.lowercased())) }
  }
  print("editor · 8 ratio handles, straight strokes, numbering, layers, 4 redaction kinds, transforms, collage, frame and \(CaptureImageFormat.available.count) formats passed")
  let table = RecognizedPage(blocks: [
    RecognizedBlock(text: "序号", rect: CGRect(x: 30, y: 20, width: 55, height: 20)),
    RecognizedBlock(text: "内容", rect: CGRect(x: 120, y: 20, width: 62, height: 20)),
    RecognizedBlock(text: "金额", rect: CGRect(x: 232, y: 21, width: 54, height: 20)),
    RecognizedBlock(text: "001", rect: CGRect(x: 32, y: 62, width: 53, height: 20)),
    RecognizedBlock(text: "12.20", rect: CGRect(x: 238, y: 61, width: 65, height: 20)),
  ]).table()
  precondition(table.last == ["001", "", "12.20"])
  let cells = table + [["002", " <A&B> ", "=1+1"]]
  precondition(CaptureSpreadsheet.pasteboard(cells).hasSuffix("'=1+1"))
  let file = try CaptureSpreadsheet.workbook(cells)
  precondition(file.prefix(4) == Data([0x50, 0x4b, 3, 4]))
  if let folder {
    try file.write(to: folder.appendingPathComponent("capture-table.xlsx"))
    let imported = try CompositionItem.load([folder.appendingPathComponent("roundtrip.png")], addingTo: [])
    precondition(imported[0].image.extent == styled.extent)
  }
  print("table · column anchors, missing cell, safe TSV and XLSX passed")
}
