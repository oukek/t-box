import Carbon

/// Register only user-selected chords. No event tap, keyboard monitor or Accessibility permission.
@MainActor
final class GlobalKeys {
  static let launcherDefault = "Ctrl+Space"
  private let signature: OSType = 0x41524b51
  private var handler: EventHandlerRef?
  private var next: UInt32 = 0
  private var keys: [String: (String, UInt32, EventHotKeyRef)] = [:]
  var invoke: ((String) -> Void)?

  private static let codes: [String: UInt32] = {
    [
      "A": UInt32(kVK_ANSI_A),
      "B": UInt32(kVK_ANSI_B),
      "C": UInt32(kVK_ANSI_C),
      "D": UInt32(kVK_ANSI_D),
      "E": UInt32(kVK_ANSI_E),
      "F": UInt32(kVK_ANSI_F),
      "G": UInt32(kVK_ANSI_G),
      "H": UInt32(kVK_ANSI_H),
      "I": UInt32(kVK_ANSI_I),
      "J": UInt32(kVK_ANSI_J),
      "K": UInt32(kVK_ANSI_K),
      "L": UInt32(kVK_ANSI_L),
      "M": UInt32(kVK_ANSI_M),
      "N": UInt32(kVK_ANSI_N),
      "O": UInt32(kVK_ANSI_O),
      "P": UInt32(kVK_ANSI_P),
      "Q": UInt32(kVK_ANSI_Q),
      "R": UInt32(kVK_ANSI_R),
      "S": UInt32(kVK_ANSI_S),
      "T": UInt32(kVK_ANSI_T),
      "U": UInt32(kVK_ANSI_U),
      "V": UInt32(kVK_ANSI_V),
      "W": UInt32(kVK_ANSI_W),
      "X": UInt32(kVK_ANSI_X),
      "Y": UInt32(kVK_ANSI_Y),
      "Z": UInt32(kVK_ANSI_Z),
      "0": UInt32(kVK_ANSI_0),
      "1": UInt32(kVK_ANSI_1),
      "2": UInt32(kVK_ANSI_2),
      "3": UInt32(kVK_ANSI_3),
      "4": UInt32(kVK_ANSI_4),
      "5": UInt32(kVK_ANSI_5),
      "6": UInt32(kVK_ANSI_6),
      "7": UInt32(kVK_ANSI_7),
      "8": UInt32(kVK_ANSI_8),
      "9": UInt32(kVK_ANSI_9),
      "Space": UInt32(kVK_Space),
    ]
  }()

  init() {
    var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
    InstallEventHandler(GetApplicationEventTarget(), { _, event, pointer in
      guard let pointer, let event else { return OSStatus(eventNotHandledErr) }
      var id = EventHotKeyID()
      guard GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID),
        nil, MemoryLayout<EventHotKeyID>.size, nil, &id) == noErr else { return OSStatus(eventNotHandledErr) }
      return MainActor.assumeIsolated {
        let owner = Unmanaged<GlobalKeys>.fromOpaque(pointer).takeUnretainedValue()
        guard id.signature == owner.signature, let item = owner.keys.first(where: { $0.value.1 == id.id }) else {
          return OSStatus(eventNotHandledErr)
        }
        owner.invoke?(item.key)
        return noErr
      }
    }, 1, &spec, Unmanaged.passUnretained(self).toOpaque(), &handler)
  }

  deinit {
    for key in keys.values { UnregisterEventHotKey(key.2) }
    if let handler { RemoveEventHandler(handler) }
  }

  private static func shortcut(_ chord: String) -> (code: UInt32, modifiers: UInt32)? {
    let parts = chord.components(separatedBy: "+")
    let flags = ["Ctrl":controlKey, "Alt":optionKey, "Shift":shiftKey, "Cmd":cmdKey]
    let modifiers = parts.dropLast().reduce(0) { $0 | (flags[$1] ?? 0) }
    guard let code = codes[parts.last ?? ""], modifiers & (cmdKey | controlKey | optionKey) != 0 else { return nil }
    return (code, UInt32(modifiers))
  }

  // macOS may accept registration even when an input source shortcut uses the same chord.
  // This is advisory only. Never change the user's system keyboard preferences.
  static func systemUses(_ chord: String) -> Bool {
    var raw: Unmanaged<CFArray>?
    guard let key = shortcut(chord), CopySymbolicHotKeys(&raw) == noErr,
      let rows = raw?.takeRetainedValue() as? [[String: Any]] else { return false }
    return rows.contains { row in
      row[kHISymbolicHotKeyEnabled] as? Bool == true &&
        row[kHISymbolicHotKeyCode] as? UInt32 == key.code &&
        row[kHISymbolicHotKeyModifiers] as? UInt32 == key.modifiers
    }
  }

  func sync(_ requested: [String: String]) -> [String] {
    for (id, value) in keys where requested[id] == nil {
      UnregisterEventHotKey(value.2)
      keys.removeValue(forKey: id)
    }
    var failed: [String] = []
    for (id, chord) in requested where keys[id]?.0 != chord {
      guard handler != nil, let shortcut = Self.shortcut(chord) else { failed.append(id); continue }
      next &+= 1
      var key: EventHotKeyRef?
      let status = RegisterEventHotKey(shortcut.code, shortcut.modifiers, EventHotKeyID(signature: signature, id: next),
        GetApplicationEventTarget(), 0, &key)
      guard status == noErr, let key else { failed.append(id); continue }
      if let old = keys[id] { UnregisterEventHotKey(old.2) }
      keys[id] = (chord, next, key)
    }
    return failed
  }
}
