import AppKit

@main
struct MacToolsRegression {
  @MainActor static func main() {
    let app = NSApplication.shared
    if CommandLine.arguments.contains("--windows") { app.setActivationPolicy(.accessory) }
    // Key-window notifications and sheet transitions require the AppKit
    // event loop. A command-line async main alone only drains dispatch work.
    Task { @MainActor in
      do {
        try await run()
        exit(EXIT_SUCCESS)
      } catch {
        fputs("Mac tools regression failed: \(error)\n", stderr)
        exit(EXIT_FAILURE)
      }
    }
    app.run()
  }

  @MainActor private static func run() async throws {
    try await MacToolChecks.finder()
    try await MacToolChecks.permissions()
    try MacToolChecks.files()
    try MacToolChecks.policies()
    try MacToolChecks.signals()
    try await MacToolChecks.protection()
    try await MacToolChecks.lifecycle()
    try await MacToolChecks.readings()
    try await MacToolChecks.reclaim()
    try await MacToolChecks.panel()
    if CommandLine.arguments.contains("--windows") { try await MacToolChecks.integration() }
    if CommandLine.arguments.contains("--live") {
      try await MacToolChecks.liveCatalog()
      try await MacToolChecks.liveSpace()
      try await MacToolChecks.liveDetails()
    }
    #if MAC_TOOLS_BRIDGE
    try await MacToolChecks.bridge()
    #endif
    print("Mac tools regression completed")
  }
}

