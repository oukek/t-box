import AppKit
import CoreBluetooth
import IOKit.ps
import Combine

@available(macOS 12, *)
@MainActor
final class IslandDevices: NSObject, ObservableObject, @preconcurrency CBCentralManagerDelegate, @preconcurrency CBPeripheralDelegate {
  struct Reading: Identifiable, Equatable {
    let id: String
    let name: String
    let percent: Int?
    let charging: Bool
    let local: Bool
  }
  @Published private(set) var computer: Reading?
  @Published private(set) var accessories: [Reading] = []
  @Published private(set) var message = ""
  @Published private(set) var denied = false
  private var central: CBCentralManager?
  private var peripherals: [UUID: CBPeripheral] = [:]
  private var timer: Timer?
  private let service = CBUUID(string: "180F")
  private let level = CBUUID(string: "2A19")

  /// No scanning or auto-pairing. Only devices already connected to macOS and advertising
  /// Battery Service are queried. Proprietary earbud telemetry is intentionally not guessed.
  func listen(visible: Bool, bluetooth: Bool, request: Bool = false) {
    if !visible && timer == nil && central == nil { return }
    if !visible || !bluetooth { disconnect() }
    if !visible {
      timer?.invalidate()
      timer = nil
      computer = nil
      return
    }
    if timer == nil {
      refresh()
      let timer = Timer(timeInterval: 45, repeats: true) { [weak self] _ in
        MainActor.assumeIsolated { self?.refresh() }
      }
      timer.tolerance = 4
      RunLoop.main.add(timer, forMode: .common)
      self.timer = timer
    }
    guard bluetooth, central == nil else { return }
    let permission = CBManager.authorization
    if permission == .denied || permission == .restricted {
      denied = true
      message = "请在系统设置的蓝牙隐私权限中允许方舟"
      return
    }
    guard request || permission == .allowedAlways else { message = "点按连接后查询蓝牙电量"; return }
    central = CBCentralManager(delegate: self, queue: .main, options: [CBCentralManagerOptionShowPowerAlertKey: false])
  }

  private func disconnect() {
    guard central != nil || !peripherals.isEmpty || denied || !message.isEmpty || !accessories.isEmpty else { return }
    for peripheral in peripherals.values {
      peripheral.delegate = nil
      central?.cancelPeripheralConnection(peripheral)
    }
    peripherals.removeAll()
    central?.delegate = nil
    central = nil
    denied = false
    message = ""
    accessories = []
  }

  func refresh() {
    computer = Self.battery()
    guard let central, central.state == .poweredOn else { return }
    let connected = central.retrieveConnectedPeripherals(withServices: [service])
    for (key, device) in peripherals where !connected.contains(device) {
      device.delegate = nil
      central.cancelPeripheralConnection(device)
      peripherals[key] = nil
    }
    accessories = connected.map { device in
      accessories.first { $0.id == device.identifier.uuidString } ??
        .init(id: device.identifier.uuidString, name: device.name ?? "蓝牙设备", percent: nil, charging: false, local: false)
    }
    message = connected.isEmpty ? "没有已连接且公开标准电量的蓝牙设备" : ""
    for device in connected {
      peripherals[device.identifier] = device
      device.delegate = self
      if device.state == .connected { device.discoverServices([service]) }
      else { central.connect(device, options: nil) }
    }
  }

  func centralManagerDidUpdateState(_ central: CBCentralManager) {
    guard self.central === central else { return }
    denied = central.state == .unauthorized
    if central.state == .poweredOn { refresh(); return }
    accessories = []
    message = denied ? "请在系统设置中允许蓝牙访问" : central.state == .poweredOff ? "蓝牙已关闭" : "蓝牙暂不可用"
  }
  func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
    if self.central === central { peripheral.discoverServices([service]) }
  }
  func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
    if let battery = peripheral.services?.first(where: { $0.uuid == service }) {
      peripheral.discoverCharacteristics([level], for: battery)
    }
  }
  func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
    if let entry = service.characteristics?.first(where: { $0.uuid == level && $0.properties.contains(.read) }) {
      peripheral.readValue(for: entry)
    }
  }
  func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
    guard error == nil, characteristic.uuid == level, let byte = characteristic.value?.first, byte <= 100,
      peripherals[peripheral.identifier] === peripheral,
      let i = accessories.firstIndex(where: { $0.id == peripheral.identifier.uuidString }) else { return }
    accessories[i] = .init(id: peripheral.identifier.uuidString, name: peripheral.name ?? "蓝牙设备",
                           percent: Int(byte), charging: false, local: false)
  }

  static func battery() -> Reading? {
    guard let info = IOPSCopyPowerSourcesInfo()?.takeRetainedValue(),
      let rows = IOPSCopyPowerSourcesList(info)?.takeRetainedValue() as? [CFTypeRef] else { return nil }
    for item in rows {
      guard let row = IOPSGetPowerSourceDescription(info, item)?.takeUnretainedValue() as? [String: Any],
        row[kIOPSTypeKey] as? String == kIOPSInternalBatteryType,
        let capacity = row[kIOPSMaxCapacityKey] as? Int, capacity > 0,
        let value = row[kIOPSCurrentCapacityKey] as? Int, (0...capacity).contains(value) else { continue }
      return .init(id: "builtin", name: "这台 Mac", percent: Int((Double(value) * 100 / Double(capacity)).rounded()),
                   charging: row[kIOPSIsChargingKey] as? Bool == true, local: true)
    }
    return nil
  }
}
