import AppKit

func checkScroll() {
  let width = 640, band = 428, fixed = 51, footer = 27, step = 141
  func pattern(_ repeatEvery: Int) -> CGImage {
    testImage(width, band + step * 5) { ctx in
      for y in 0..<(band + step * 5) {
        for x in 0..<8 {
          let value = (y % repeatEvery + 13) * (5453 + x * 763) * 3701
          ctx.setFillColor(CaptureColor(value).color.cgColor)
          ctx.fill(CGRect(x: x * 80, y: y, width: 80, height: 1))
        }
      }
    }
  }
  let source = pattern(2000)
  func segment(_ image: CGImage, at y: Int, body: Int = 428) -> CGImage {
    testImage(width, body + fixed + footer) { ctx in
      ctx.setFillColor(CaptureColor(0xf4f4f4).color.cgColor)
      ctx.fill(CGRect(x: 0, y: 0, width: width, height: fixed))
      ctx.setFillColor(CaptureColor(0x2e2030).color.cgColor)
      ctx.fill(CGRect(x: 0, y: fixed + body, width: width, height: footer))
      let part = image.cropping(to: CGRect(x: 0, y: y, width: width, height: body))!
      ctx.drawTopLeft(part, in: part.extent.offsetBy(dx: 0, dy: CGFloat(fixed)))
    }
  }
  let stitcher = ScrollStitcher()
  for i in 0...4 {
    let frame = segment(source, at: step * i)
    precondition(stitcher.add(frame) == .added, "Wrong alignment at \(i)")
    precondition(stitcher.add(frame) == .duplicate)
  }
  let expected = segment(source, at: 0, body: band + step * 4)
  let merged = stitcher.render()!
  precondition(CaptureImage.png(expected) == CaptureImage.png(merged))
  precondition(stitcher.add(segment(source, at: step * 2)) == .ambiguous)
  stitcher.undo()
  precondition(stitcher.height == fixed + band + footer + step * 3)
  precondition(stitcher.summary.count == 4 && stitcher.summary.preview != nil)
  let repeated = pattern(40)
  let other = ScrollStitcher()
  precondition(other.add(segment(repeated, at: 0)) == .added)
  precondition(other.add(segment(repeated, at: 52)) == .ambiguous)
  let limited = ScrollStitcher(pixelLimit: 340000)
  precondition(limited.add(segment(source, at: 0)) == .added)
  precondition(limited.add(segment(source, at: step)) == .limit && limited.count == 1)
  print("scroll · 5 frames, \(merged.width)×\(merged.height) byte-identical PNG with fixed header/footer, reverse, duplicates, ambiguity, undo and limit passed")
}
