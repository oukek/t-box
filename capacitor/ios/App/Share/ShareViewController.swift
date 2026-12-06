import UIKit
import UniformTypeIdentifiers

final class ShareViewController: UIViewController {
    private let status = UILabel()
    private let save = UIButton(type: .system)
    private var started = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        status.text = "保存到方舟后，打开方舟选择接收应用。"
        status.numberOfLines = 0
        save.setTitle("发送到方舟", for: .normal)
        save.addTarget(self, action: #selector(receive), for: .touchUpInside)
        let cancel = UIButton(type: .system)
        cancel.setTitle("取消", for: .normal)
        cancel.addTarget(self, action: #selector(close), for: .touchUpInside)
        let stack = UIStackView(arrangedSubviews: [status, save, cancel])
        stack.axis = .vertical
        stack.spacing = 14
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        NSLayoutConstraint.activate([stack.centerYAnchor.constraint(equalTo: view.centerYAnchor), stack.leadingAnchor.constraint(equalTo: view.layoutMarginsGuide.leadingAnchor), stack.trailingAnchor.constraint(equalTo: view.layoutMarginsGuide.trailingAnchor)])
    }

    @objc private func close() { extensionContext?.completeRequest(returningItems: nil) }
    @objc private func receive() {
        guard !started else { return }
        started = true
        save.isEnabled = false
        Task { @MainActor in
            do {
                guard let dir = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group.cn.tboxos.ark")?.appendingPathComponent("Incoming") else { throw CocoaError(.fileWriteNoPermission) }
                try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                var files = [[String:String]](), text = [String](), total = 0
                let providers = (extensionContext?.inputItems as? [NSExtensionItem] ?? []).flatMap { $0.attachments ?? [] }
                guard providers.count <= 10 else { throw CocoaError(.fileReadTooLarge) }
                for provider in providers {
                    if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) && !provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
                        let item = try await provider.loadItem(forTypeIdentifier: UTType.url.identifier)
                        if let url = item as? URL { text.append(url.absoluteString); continue }
                    }
                    if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) && !provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
                        let item = try await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier)
                        if let string = item as? String { text.append(string); continue }
                    }
                    if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier),
                       let url = try await provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier) as? URL, url.isFileURL {
                        let access = url.startAccessingSecurityScopedResource()
                        defer { if access { url.stopAccessingSecurityScopedResource() } }
                        let info = try url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey, .contentTypeKey])
                        guard info.isRegularFile == true, let size = info.fileSize, size <= 16777216-total else { throw CocoaError(.fileReadTooLarge) }
                        let bytes = try Data(contentsOf:url)
                        guard bytes.count <= 16777216-total else { throw CocoaError(.fileReadTooLarge) }
                        total += bytes.count
                        files.append(["name":url.lastPathComponent,"type":info.contentType?.preferredMIMEType ?? "application/octet-stream","data":bytes.base64EncodedString()])
                        continue
                    }
                    guard let type = provider.registeredTypeIdentifiers.first(where: { UTType($0)?.conforms(to: .data) == true && $0 != UTType.fileURL.identifier }) else { throw CocoaError(.fileReadUnsupportedScheme) }
                    let remaining = 16777216 - total
                    let (name,data): (String,Data) = try await withCheckedThrowingContinuation { continuation in
                        provider.loadFileRepresentation(forTypeIdentifier: type) { url,error in
                            do {
                                guard let url else { throw error ?? CocoaError(.fileReadUnknown) }
                                let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize
                                guard let size, size <= remaining else { throw CocoaError(.fileReadTooLarge) }
                                let bytes = try Data(contentsOf: url)
                                guard bytes.count <= remaining else { throw CocoaError(.fileReadTooLarge) }
                                continuation.resume(returning: (url.lastPathComponent,bytes))
                            } catch { continuation.resume(throwing: error) }
                        }
                    }
                    total += data.count
                    files.append(["name":name,"type":UTType(type)?.preferredMIMEType ?? "application/octet-stream","data":data.base64EncodedString()])
                }
                let message = text.joined(separator: "\n")
                guard message.count <= 60000, !message.isEmpty || !files.isEmpty else { throw CocoaError(.fileReadCorruptFile) }
                let previous = try FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.contentModificationDateKey])
                for url in previous where (try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate)?.timeIntervalSinceNow ?? 0 < -600 { try? FileManager.default.removeItem(at: url) }
                guard try FileManager.default.contentsOfDirectory(atPath: dir.path).count < 8 else { throw CocoaError(.fileWriteOutOfSpace) }
                let json = try JSONSerialization.data(withJSONObject: ["files":files,"text":message])
                try json.write(to: dir.appendingPathComponent(UUID().uuidString), options: [.atomic, .completeFileProtection])
                close()
            } catch {
                status.text = "无法接收，请检查文件格式和大小（最多 10 个、合计 16 MB）。"
                started = false; save.isEnabled = true
            }
        }
    }
}
