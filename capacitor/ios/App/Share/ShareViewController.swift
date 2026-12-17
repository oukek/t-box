import ImageIO
import UIKit
import UniformTypeIdentifiers
import UserNotifications

@MainActor
final class ShareViewController: UIViewController {
    private struct SharedFile {
        let name: String
        let type: String
        let data: Data
    }

    private struct SharedContent {
        let files: [SharedFile]
        let text: String
    }

    private static let maxBytes = 16 * 1024 * 1024
    private static let maxFiles = 10
    private let titleLabel = UILabel()
    private let status = UILabel()
    private let details = UILabel()
    private let preview = UIImageView()
    private let primary = UIButton(type: .system)
    private let cancel = UIButton(type: .system)
    private var content: SharedContent?
    private var saved = false
    private var finished = false
    private var loading: Task<Void, Never>?

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        titleLabel.text = "方舟"
        titleLabel.font = .preferredFont(forTextStyle: .title2)
        titleLabel.adjustsFontForContentSizeCategory = true
        titleLabel.accessibilityTraits.insert(.header)

        status.font = .preferredFont(forTextStyle: .body)
        details.font = .preferredFont(forTextStyle: .subheadline)
        details.textColor = .secondaryLabel
        for label in [status, details] {
            label.numberOfLines = 0
            label.adjustsFontForContentSizeCategory = true
        }

        preview.contentMode = .scaleAspectFit
        preview.backgroundColor = .secondarySystemBackground
        preview.layer.cornerRadius = 12
        preview.clipsToBounds = true
        preview.isHidden = true
        preview.isAccessibilityElement = true
        preview.accessibilityLabel = "分享的图片预览"
        preview.heightAnchor.constraint(equalToConstant: 180).isActive = true

        primary.configuration = .filled()
        primary.setTitle("选择应用接收", for: .normal)
        primary.addTarget(self, action: #selector(receive), for: .touchUpInside)
        primary.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        cancel.setTitle("取消", for: .normal)
        cancel.addTarget(self, action: #selector(close), for: .touchUpInside)
        cancel.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true

        let scroll = UIScrollView()
        let stack = UIStackView(arrangedSubviews: [titleLabel, preview, details, status, primary, cancel])
        stack.axis = .vertical
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false
        scroll.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(scroll)
        scroll.addSubview(stack)
        let margins = view.layoutMarginsGuide
        NSLayoutConstraint.activate([
            scroll.topAnchor.constraint(equalTo: margins.topAnchor),
            scroll.bottomAnchor.constraint(equalTo: margins.bottomAnchor),
            scroll.leadingAnchor.constraint(equalTo: margins.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: margins.trailingAnchor),
            stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor),
            stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor),
            stack.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor),
            stack.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor),
        ])
        prepare()
    }

    private func prepare() {
        status.text = "正在读取分享内容…"
        primary.isEnabled = false
        loading = Task {
            do {
                let input = try await readContent()
                try Task.checkCancellation()
                content = input
                let names = input.files.prefix(3).map(\.name)
                let remaining = input.files.count - names.count
                let textPreview = String(input.text.prefix(180)) + (input.text.count > 180 ? "…" : "")
                details.text = (Array(names) + (remaining > 0 ? ["另有 \(remaining) 个文件"] : []) + (input.text.isEmpty ? [] : [textPreview])).joined(separator: "\n")
                if let image = input.files.first(where: { $0.type.hasPrefix("image/") }),
                   let source = CGImageSourceCreateWithData(image.data as CFData, nil),
                   let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                    kCGImageSourceCreateThumbnailFromImageAlways: true,
                    kCGImageSourceCreateThumbnailWithTransform: true,
                    kCGImageSourceThumbnailMaxPixelSize: 720,
                   ] as CFDictionary) {
                    preview.image = UIImage(cgImage: thumbnail)
                    preview.isHidden = false
                }
                status.text = "打开方舟，选择接收此内容的应用。"
                primary.setTitle("选择应用接收", for: .normal)
                primary.isEnabled = true
            } catch is CancellationError {
                return
            } catch {
                status.text = "无法读取分享内容，请检查文件格式和大小（最多 10 个文件、合计 16 MB）。"
                primary.setTitle("重新读取", for: .normal)
                primary.isEnabled = true
            }
        }
    }

    @objc private func close() {
        guard !finished else { return }
        finished = true
        loading?.cancel()
        if saved {
            extensionContext?.completeRequest(returningItems: nil)
        } else {
            extensionContext?.cancelRequest(withError: CocoaError(.userCancelled))
        }
    }

    @objc private func receive() {
        if saved {
            close()
            return
        }
        guard let content else {
            prepare()
            return
        }
        primary.isEnabled = false
        cancel.isEnabled = false
        status.text = "正在保存到方舟…"
        Task {
            do {
                let id = try save(content)
                saved = true
                titleLabel.text = "已保存到方舟"
                status.text = "正在打开方舟…"
                cancel.setTitle("完成", for: .normal)
                cancel.isEnabled = true
                if await openArk() {
                    close()
                    return
                }
                guard !finished else { return }
                status.text = "打开方舟即可选择接收应用。分享内容保留 10 分钟。"
                primary.setTitle("完成", for: .normal)
                primary.isEnabled = true
                cancel.isHidden = true
                if await scheduleReminder(id: id) {
                    status.text = "点接收提醒，或打开方舟选择接收应用。分享内容保留 10 分钟。"
                }
                UIAccessibility.post(notification: .screenChanged, argument: titleLabel)
            } catch {
                status.text = "未能保存到方舟，请稍后重试。"
                cancel.isEnabled = true
            }
            primary.isEnabled = true
        }
    }

    private func openArk() async -> Bool {
        guard let url = URL(string: "tbox://receive-share") else { return false }
        // Share Extensions have no supported host-launch API. Use the responder
        // chain for a best-effort handoff after the App Group write succeeds.
        var responder: UIResponder? = self
        while let current = responder {
            if let application = current as? UIApplication {
                return await application.open(url, options: [:])
            }
            responder = current.next
        }
        return false
    }

    private func readContent() async throws -> SharedContent {
        var files: [SharedFile] = [], texts: [String] = [], total = 0
        let providers = (extensionContext?.inputItems as? [NSExtensionItem] ?? []).flatMap { $0.attachments ?? [] }
        guard providers.count <= Self.maxFiles else { throw CocoaError(.fileReadTooLarge) }
        for provider in providers {
            try Task.checkCancellation()
            if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier),
               let url = try await provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier) as? URL, url.isFileURL {
                let access = url.startAccessingSecurityScopedResource()
                defer { if access { url.stopAccessingSecurityScopedResource() } }
                let info = try url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey, .contentTypeKey])
                guard info.isRegularFile == true, let size = info.fileSize, size <= Self.maxBytes - total else {
                    throw CocoaError(.fileReadTooLarge)
                }
                let data = try Data(contentsOf: url)
                guard data.count <= Self.maxBytes - total else { throw CocoaError(.fileReadTooLarge) }
                total += data.count
                files.append(SharedFile(name: url.lastPathComponent, type: info.contentType?.preferredMIMEType ?? "application/octet-stream", data: data))
                continue
            }

            let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
            if let image = types.first(where: { $0.conforms(to: .image) }) {
                let file = try await readFile(provider, type: image, remaining: Self.maxBytes - total)
                total += file.data.count
                files.append(file)
                continue
            }
            if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
               let url = try await provider.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL, !url.isFileURL {
                texts.append(url.absoluteString)
                continue
            }
            if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier),
               let text = try await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier) as? String {
                texts.append(text)
                continue
            }
            guard let type = types.first(where: { $0.conforms(to: .data) && $0 != .fileURL }) else {
                throw CocoaError(.fileReadUnsupportedScheme)
            }
            let file = try await readFile(provider, type: type, remaining: Self.maxBytes - total)
            total += file.data.count
            files.append(file)
        }
        let text = texts.joined(separator: "\n")
        guard text.count <= 60000, !text.isEmpty || !files.isEmpty else { throw CocoaError(.fileReadCorruptFile) }
        return SharedContent(files: files, text: text)
    }

    private func readFile(_ provider: NSItemProvider, type: UTType, remaining: Int) async throws -> SharedFile {
        try await withCheckedThrowingContinuation { continuation in
            provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, error in
                do {
                    guard let url else { throw error ?? CocoaError(.fileReadUnknown) }
                    guard let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= remaining else {
                        throw CocoaError(.fileReadTooLarge)
                    }
                    let data = try Data(contentsOf: url)
                    guard data.count <= remaining else { throw CocoaError(.fileReadTooLarge) }
                    continuation.resume(returning: SharedFile(name: url.lastPathComponent, type: type.preferredMIMEType ?? "application/octet-stream", data: data))
                } catch {
                    continuation.resume(throwing: error)
                }
            }
        }
    }

    private func save(_ content: SharedContent) throws -> UUID {
        guard let dir = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group.cn.tboxos.ark")?.appendingPathComponent("Incoming") else {
            throw CocoaError(.fileWriteNoPermission)
        }
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let previous = try FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.contentModificationDateKey])
        for url in previous where (try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate)?.timeIntervalSinceNow ?? 0 < -600 {
            try? FileManager.default.removeItem(at: url)
        }
        guard try FileManager.default.contentsOfDirectory(atPath: dir.path).count < 8 else { throw CocoaError(.fileWriteOutOfSpace) }
        let files = content.files.map { ["name": $0.name, "type": $0.type, "data": $0.data.base64EncodedString()] }
        let json = try JSONSerialization.data(withJSONObject: ["files": files, "text": content.text])
        let id = UUID()
        try json.write(to: dir.appendingPathComponent(id.uuidString), options: [.atomic, .completeFileProtection])
        return id
    }

    private func scheduleReminder(id: UUID) async -> Bool {
        let center = UNUserNotificationCenter.current()
        let settings = await center.notificationSettings()
        guard settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional else {
            return false
        }
        let notification = UNMutableNotificationContent()
        notification.title = "有待接收的分享"
        notification.body = "打开方舟，选择接收应用。"
        let reminder = UNNotificationRequest(identifier: "incoming-share-" + id.uuidString.lowercased(), content: notification, trigger: nil)
        do {
            try await center.add(reminder)
            return true
        } catch {
            return false
        }
    }
}
