import AppKit
import Security

struct DesktopSnapshot: Encodable {
    let session: SecuritySessionId
    let voiceOverEnabled: Bool
    let voiceOverRunning: Bool
}

var session: SecuritySessionId = 0
var attributes: SessionAttributeBits = []
guard SessionGetInfo(callerSecuritySession, &session, &attributes) == errSecSuccess,
    attributes.contains(.sessionHasGraphicAccess)
else {
    fputs("A logged-in graphical session is required to check macOS VoiceOver.\n", stderr)
    exit(1)
}

let identifierResource = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().appendingPathComponent("VoiceOverBundleIdentifier.plist")
let voiceOverBundleIdentifier = try PropertyListDecoder().decode(
    String.self, from: Data(contentsOf: identifierResource))

let snapshot = DesktopSnapshot(
    session: session, voiceOverEnabled: NSWorkspace.shared.isVoiceOverEnabled,
    voiceOverRunning: !NSRunningApplication.runningApplications(
        withBundleIdentifier: voiceOverBundleIdentifier
    ).isEmpty)
print(String(decoding: try JSONEncoder().encode(snapshot), as: UTF8.self))
