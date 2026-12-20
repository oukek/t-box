import Foundation

/// Development installs and in-place updates can leave the Finder extension
/// undiscovered. Register only the embedded instance of this signed app when
/// the user opens extension settings. PlugInKit's election stays untouched.
enum FinderRegistration {
  static func embedded(in host: Bundle) -> URL? {
    guard let identifier = host.bundleIdentifier, let folder = host.builtInPlugInsURL else { return nil }
    let url = folder.appendingPathComponent("ArkFinder.appex", isDirectory: true)
    guard let plugin = Bundle(url: url), plugin.bundleIdentifier == identifier + ".finder",
      let metadata = plugin.object(forInfoDictionaryKey: "NSExtension") as? [String: Any],
      metadata["NSExtensionPointIdentifier"] as? String == "com.apple.FinderSync",
      let executable = plugin.executableURL, FileManager.default.isExecutableFile(atPath: executable.path),
      url.resolvingSymlinksInPath().path == host.bundleURL.resolvingSymlinksInPath()
        .appendingPathComponent("Contents/PlugIns/ArkFinder.appex").path else { return nil }
    return url
  }

  static func register(in host: Bundle = .main) -> Bool {
    guard let url = embedded(in: host) else { return false }
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/pluginkit")
    process.arguments = ["-a", url.path]
    process.standardOutput = FileHandle.nullDevice
    process.standardError = FileHandle.nullDevice
    process.standardInput = FileHandle.nullDevice
    do { try process.run() } catch { return false }
    DispatchQueue.global().asyncAfter(deadline: .now() + 5) { [weak process] in
      if let process, process.isRunning { process.terminate() }
    }
    process.waitUntilExit()
    return process.terminationStatus == 0
  }
}
