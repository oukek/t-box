import SwiftUI

@available(macOS 12, *)
struct IslandForecast: View {
  @ObservedObject var weather: IslandWeather
  var compact = false
  @State private var query = ""
  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      if !compact {
        HStack {
          IslandField(placeholder: "输入城市名", text: $query, submit: search)
          IslandButton("查询", color: IslandColor.mint, compact: true, action: search)
          if weather.city != nil {
            IslandButton("清除城市", compact: true) { weather.choose(nil); query = "" }
          }
        }
      }
      if !compact && !weather.places.isEmpty {
        ScrollView {
          ForEach(weather.places) { place in
            Button { weather.choose(place); query = "" } label: {
              HStack {
                Text(verbatim: place.label).lineLimit(1)
                Spacer()
                Image(systemName: "chevron.right")
              }.padding(8).background(IslandColor.tile).cornerRadius(7)
            }
          }
        }
      } else if let observation = weather.weather {
        HStack(spacing: 13) {
          Image(systemName: observation.description.1).symbolRenderingMode(.multicolor).font(.system(size: compact ? 25 : 42))
          VStack(alignment: .leading, spacing: 5) {
            Text(observation.city.name + " · " + observation.description.0).lineLimit(1)
            Text("\(Int(observation.value.rounded()))°").font(.system(size: compact ? 30 : 42, weight: .light)).monospacedDigit()
            Text("24 小时  \(Int(observation.low.rounded()))° – \(Int(observation.high.rounded()))°")
              .font(.callout).foregroundColor(IslandColor.muted)
          }
          Spacer()
          if !compact {
            IslandButton("刷新", "arrow.clockwise", compact: true, iconOnly: true) { weather.refresh(force: true) }
          }
        }.frame(maxHeight: .infinity)
        Text("更新于 " + observation.date.formatted(date: .abbreviated, time: .shortened)).font(.caption).foregroundColor(IslandColor.muted)
      } else if weather.busy {
        ProgressView().controlSize(.small).frame(maxWidth: .infinity, maxHeight: .infinity)
      } else if weather.city != nil {
        if compact { IslandEmpty(icon: "cloud", text: "点按天气重试") }
        else { IslandButton("重试", "arrow.clockwise") { weather.refresh(force: true) } }
      } else {
        IslandEmpty(icon: "cloud.sun", text: compact ? "点按天气选择城市" : "选择城市查看天气",
                    detail: compact ? nil : "系统查询城市名，MET Norway 按所选城市的近似坐标提供预报。无需定位。")
      }
      if !weather.message.isEmpty { Text(weather.message).foregroundColor(IslandColor.gold).font(.caption) }
      if !compact || weather.weather != nil {
        HStack(spacing: 5) {
          Link("MET Norway", destination: URL(string: "https://api.met.no/weatherapi/locationforecast/2.0/documentation")!)
          Link("CC BY 4.0", destination: URL(string: "https://creativecommons.org/licenses/by/4.0/")!)
          if !compact { Text("已汇总未来 24 小时气温").foregroundColor(IslandColor.muted) }
        }.font(.caption).foregroundColor(IslandColor.mint)
      }
    }
  }
  private func search() { weather.search(query) }
}

@available(macOS 12, *)
struct IslandBattery: View {
  let model: IslandModel
  @ObservedObject var devices: IslandDevices
  var compact = false
  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      ScrollView {
        VStack(alignment: .leading, spacing: 11) {
          if let local = devices.computer { row(local) }
          ForEach(devices.accessories) { item in row(item) }
          if !devices.message.isEmpty {
            Text(devices.message).font(.callout).foregroundColor(IslandColor.muted).fixedSize(horizontal: false, vertical: true)
          }
        }
      }
      if !compact {
        Text("只查询已连接设备的标准电量服务，部分耳机没有公开电量。")
          .font(.caption).foregroundColor(IslandColor.muted)
        HStack {
          IslandButton(model.preferences.bluetooth ? "停用蓝牙电量" : "启用蓝牙电量", color: IslandColor.mint, compact: true) {
            model.toggleBluetooth(!model.preferences.bluetooth)
          }
          if devices.denied {
            IslandButton("打开蓝牙权限", compact: true) { model.reviewPermission(.bluetooth) }
          }
          Spacer()
          IslandButton("刷新", "arrow.clockwise", compact: true) {
            devices.listen(visible: true, bluetooth: model.preferences.bluetooth, request: true)
            devices.refresh()
          }
        }
      }
    }
  }
  private func row(_ item: IslandDevices.Reading) -> some View {
    HStack(spacing: 9) {
      Image(systemName: item.local ? "laptopcomputer" : "headphones")
      Text(verbatim: item.name).lineLimit(1)
      Spacer()
      if item.charging { Image(systemName: "bolt.fill").foregroundColor(IslandColor.gold) }
      Text(item.percent.map { "\($0)%" } ?? "电量不可用").monospacedDigit().foregroundColor(IslandColor.mint)
    }.padding(.vertical, 6)
  }
}

@available(macOS 12, *)
struct IslandCameraView: View {
  @ObservedObject var camera: IslandCamera
  let model: IslandModel
  var body: some View {
    VStack(spacing: 8) {
      if camera.running {
        IslandMirror(session: camera.session).clipShape(RoundedRectangle(cornerRadius: 14))
      } else {
        IslandEmpty(icon: "video", text: camera.starting ? "正在开启摄像头" : "镜像检查",
                    detail: camera.message.isEmpty ? "仅在本机预览，不拍照、不录像，离开即停止。" : camera.message)
      }
      HStack {
        if camera.denied {
          IslandButton("前往摄像头设置", "arrow.up.right", color: IslandColor.mint) { model.reviewPermission(.camera) }
        }
        IslandButton(camera.running ? "停止镜像" : "开启镜像", camera.running ? "video.slash" : "video",
                     color: camera.running ? IslandColor.gold : IslandColor.mint) {
          if camera.running { camera.stop() } else { camera.start() }
        }.disabled(camera.starting)
      }
    }.onDisappear { camera.stop() }
  }
}

