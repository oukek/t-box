import Foundation

/// A single-sheet OOXML workbook. Inline strings preserve leading zeroes and
/// prevent OCR text such as "=HYPERLINK(...)" from becoming an executable formula.
enum CaptureSpreadsheet {
  static func pasteboard(_ rows: [[String]]) -> String {
    rows.map { row in
      row.map { value in
        let clean = value.replacingOccurrences(of: #"[\t\r\n]+"#, with: " ", options: .regularExpression)
        let first = clean.trimmingCharacters(in: .whitespaces).first
        return first.map { "=+-@".contains($0) } == true ? "'" + clean : clean
      }.joined(separator: "\t")
    }.joined(separator: "\n")
  }

  static func workbook(_ rows: [[String]]) throws -> Data {
    guard !rows.isEmpty, rows.count <= 1000, rows.allSatisfy({ !$0.isEmpty && $0.count <= 64 }),
          rows.reduce(0, { $0 + $1.reduce(0) { $0 + $1.utf8.count } }) < 4_000_000 else {
      throw CaptureFailure("表格过大，请缩小范围后重试")
    }
    let ns = "http://schemas.openxmlformats.org"
    let relations = ns + "/officeDocument/2006/relationships"
    func relationships(_ kind: String, target: String) -> String {
      """
      <Relationships xmlns="\(ns)/package/2006/relationships"><Relationship Id="rId1" Type="\(relations)/\(kind)" Target="\(target)"/></Relationships>
      """
    }
    let types = """
    <Types xmlns="\(ns)/package/2006/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/>
    <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
    <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
    </Types>
    """
    let sheetNS = ns + "/spreadsheetml/2006/main"
    let book = """
    <workbook xmlns="\(sheetNS)" xmlns:r="\(relations)"><sheets><sheet name="截图表格" sheetId="1" r:id="rId1"/></sheets></workbook>
    """
    var sheet = "<worksheet xmlns=\"\(sheetNS)\"><sheetFormatPr defaultColWidth=\"20\" defaultRowHeight=\"20\"/><sheetData>"
    for (i, row) in rows.enumerated() {
      sheet += "<row r=\"\(i + 1)\">"
      for (j, raw) in row.enumerated() {
        var n = j + 1, column = ""
        while n > 0 {
          n -= 1
          column = String(UnicodeScalar(65 + n % 26)!) + column
          n /= 26
        }
        guard raw.utf16.count <= 32767 else { throw CaptureFailure("单元格内容过长，请缩短后重试") }
        let text = String(raw.unicodeScalars.filter { ($0.value >= 32 && $0.value != 65535 && $0.value != 65534) || [9, 10, 13].contains($0.value) })
          .replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
          .replacingOccurrences(of: ">", with: "&gt;")
        sheet += "<c r=\"\(column)\(i + 1)\" t=\"inlineStr\"><is><t xml:space=\"preserve\">\(text)</t></is></c>"
      }
      sheet += "</row>"
    }
    sheet += "</sheetData></worksheet>"
    return archive([
      ("[Content_Types].xml", types), ("_rels/.rels", relationships("officeDocument", target: "xl/workbook.xml")),
      ("xl/workbook.xml", book), ("xl/_rels/workbook.xml.rels", relationships("worksheet", target: "worksheets/sheet1.xml")),
      ("xl/worksheets/sheet1.xml", sheet),
    ])
  }

  // The fixed set of XML parts uses ZIP's stored method. No external process, filesystem or embedded macros.
  private static func archive(_ files: [(String, String)]) -> Data {
    let table: [UInt32] = (0..<256).map { value in
      var v = UInt32(value)
      for _ in 0..<8 { v = v & 1 != 0 ? (v >> 1) ^ 0xedb88320 : v >> 1 }
      return v
    }
    var output = Data(), directory = Data()
    for (name, xml) in files {
      let file = Data(name.utf8), bytes = Data(xml.utf8), offset = output.count
      var crc = ~UInt32(0)
      for byte in bytes { crc = (crc >> 8) ^ table[Int((crc ^ UInt32(byte)) & 255)] }
      var header = Data()
      for v in [20, 0, 0, 0, 33] { header.le(UInt16(v)) }
      header.le(~crc)
      header.le(UInt32(bytes.count))
      header.le(UInt32(bytes.count))
      header.le(UInt16(file.count))
      header.le(UInt16(0))
      output.le(UInt32(0x04034b50))
      output += header + file + bytes
      directory.le(UInt32(0x02014b50))
      directory.le(UInt16(20))
      directory += header
      directory += Data(repeating: 0, count: 10)
      directory.le(UInt32(offset))
      directory += file
    }
    let start = output.count
    output += directory
    output.le(UInt32(0x06054b50))
    output.le(UInt32(0))
    output.le(UInt16(files.count))
    output.le(UInt16(files.count))
    output.le(UInt32(directory.count))
    output.le(UInt32(start))
    output.le(UInt16(0))
    return output
  }
}

private extension Data {
  mutating func le<T: FixedWidthInteger>(_ value: T) {
    Swift.withUnsafeBytes(of: value.littleEndian) { append(contentsOf: $0) }
  }
}
