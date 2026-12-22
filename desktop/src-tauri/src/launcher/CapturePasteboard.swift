import AppKit

/// Keep only the change number. Verifying our write must never read or
/// overwrite data another app could have placed on the clipboard since.
@MainActor
struct CapturePasteboardWrite {
  private let board: NSPasteboard
  let change: Int
  var isCurrent: Bool { board.changeCount == change }

  init?(to board: NSPasteboard, data: Data, type: NSPasteboard.PasteboardType) {
    guard !data.isEmpty, type == .png || type == .string else { return nil }
    self.board = board
    change = board.prepareForNewContents(with: .currentHostOnly)
    guard board.setData(data, forType: type), isCurrent else { return nil }
  }
}
