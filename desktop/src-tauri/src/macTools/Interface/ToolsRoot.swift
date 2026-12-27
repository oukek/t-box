import SwiftUI

@available(macOS 12, *)
struct MacToolsRoot: View {
  @ObservedObject var hub: MacToolsHub
  var body: some View {
    HStack(spacing: 0) {
      navigation.frame(width: 184)
      Divider()
      VStack(spacing: 0) {
        HStack {
          Text(verbatim: hub.page.info.title).font(.system(size: 16, weight: .semibold))
          Spacer()
          if [.space, .large, .duplicates, .photos, .clean, .privacy, .applications].contains(hub.page) {
            Button { hub.permissionSheet = true } label: { Label("系统权限", systemImage: "lock.shield") }
              .sheet(isPresented: $hub.permissionSheet) {
                VStack(spacing: 0) {
                  HStack {
                    Text("系统权限").font(.headline)
                    Spacer()
                    Button("完成") { hub.permissionSheet = false }.buttonStyle(LauncherButtonStyle()).keyboardShortcut(.cancelAction)
                  }.padding(15)
                  Divider()
                  MacPermissionsView(finder: hub.finder, trash: hub.trash, review: hub.review, island: hub.islandSupported)
                }.frame(width: 530, height: 465)
              }
          }
          if hub.page == .monitor {
            Button("硬件信息") { hub.navigate(.hardware) }
            Button("清理垃圾") {
              if hub.navigate(.clean) { hub.scanCleanupIfIdle() }
            }.help("扫描所选范围，确认后才会移到废纸篓")
          } else if hub.page == .space {
            MacDiskStatus(monitor: hub.performance)
          }
        }.padding(.horizontal, 21).frame(height: 52).buttonStyle(LauncherButtonStyle())
        Divider()
        page.id(hub.page).frame(maxWidth: .infinity, maxHeight: .infinity)
      }.background(Color(nsColor: .windowBackgroundColor))
    }.accentColor(LauncherStyle.accent)
      .sheet(isPresented: $hub.reminders) {
        MacTrashSettings(model: hub.trash, dismiss: { hub.reminders = false })
      }
      .overlay(alignment: .bottom) {
        MacNotice(text: hub.notice).task(id: hub.notice) {
          guard !hub.notice.isEmpty else { return }
          try? await Task.sleep(nanoseconds: 4_000_000_000)
          if !Task.isCancelled { hub.notice = "" }
        }
      }
  }

  @ViewBuilder private var page: some View {
    switch hub.page {
    case .monitor:
      MacPerformancePanel(monitor: hub.performance, compact: false) { hub.navigate($0) }
    case .network: MacNetworkView(monitor: hub.performance)
    case .hardware: MacHardwareView(monitor: hub.performance)
    case .applications:
      MacApplicationsView(review: hub.review, settings: { hub.reminders = true })
    case .startup: MacStartupView()
    case .finder: MacFinderView(model: hub.finder, window: { hub.window })
    case .permissions: MacPermissionsView(finder: hub.finder, trash: hub.trash, island: hub.islandSupported)
    case .protection: MacProtectionView(model: hub.protection)
    case .photos where hub.library:
      MacPhotoView(model: hub.photos, back: { hub.library = false })
    default:
      MacReviewView(tool: hub.page, model: hub.review, library: {
        hub.library = true
        hub.photos.start()
      }, reminders: { hub.reminders = true })
    }
  }

  private var navigation: some View {
    VStack(spacing: 0) {
      ScrollView {
        VStack(alignment: .leading, spacing: 16) {
          ForEach(MacTool.sections.indices, id: \.self) { index in
            let section = MacTool.sections[index]
            VStack(alignment: .leading, spacing: 3) {
              Text(verbatim: section.title).font(.system(size: 11, weight: .medium))
                .foregroundStyle(.secondary).padding(.leading, 10).padding(.bottom, 4)
              ForEach(section.entries) { tool in
                MacNavigationItem(tool: tool, selected: tool == hub.page) { hub.navigate(tool) }
              }
            }
          }
        }.padding(.horizontal, 12).padding(.vertical, 15)
      }
      MacReminderEntry(model: hub.trash, select: hub.openResiduals, settings: { hub.reminders = true })
    }.background(.thinMaterial)
  }
}

@available(macOS 12, *)
private struct MacNavigationItem: View {
  let tool: MacTool
  let selected: Bool
  let activate: () -> Void
  @State private var over = false
  var body: some View {
    Button(action: activate) {
      HStack(spacing: 9) {
        Image(systemName: tool.info.icon).font(.system(size: 14, weight: .medium))
          .frame(width: 21).foregroundColor(selected ? LauncherStyle.accent : .secondary)
        Text(verbatim: tool.info.title).font(.system(size: 13.5, weight: selected ? .semibold : .regular))
        Spacer()
      }.foregroundColor(selected ? LauncherStyle.accent : .primary)
        .padding(.horizontal, 9).frame(height: 32).contentShape(Rectangle())
        .background((selected ? LauncherStyle.accent : Color.primary).opacity(selected ? 0.12 : over ? 0.05 : 0))
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    }.buttonStyle(.plain).onHover { over = $0 }.accessibilityAddTraits(selected ? .isSelected : [])
  }
}

