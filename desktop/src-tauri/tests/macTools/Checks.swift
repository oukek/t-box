import AppKit

@main
struct MacToolsRegression {
  @MainActor static func main() async throws {
    _ = NSApplication.shared
    try await MacToolChecks.finder()
    try MacToolChecks.files()
    try MacToolChecks.policies()
    try MacToolChecks.signals()
    try await MacToolChecks.protection()
    try await MacToolChecks.lifecycle()
    try await MacToolChecks.readings()
    try await MacToolChecks.reclaim()
    try await MacToolChecks.panel()
    if CommandLine.arguments.contains("--windows") { try await MacToolChecks.integration() }
    #if MAC_TOOLS_BRIDGE
    try await MacToolChecks.bridge()
    #endif
    print("Mac tools regression completed")
  }
}

