import AppKit
@preconcurrency import ApplicationServices
import Foundation

struct ForegroundWindow: Encodable {
    let bundleId: String
    let processId: pid_t
    let windowTitle: String
}

struct ForegroundWindowError: LocalizedError {
    var errorDescription: String? { "The foreground Safari window could not be verified." }
}

struct ObservationError: LocalizedError {
    let message: String

    var errorDescription: String? { message }
}

enum VoiceOverMove: String {
    case forward, backward, out
    case inward = "in"

    private var scriptDirection: String {
        switch self {
        case .forward: "right"
        case .backward: "left"
        case .inward: "into item"
        case .out: "out of item"
        }
    }

    @MainActor
    func send() throws {
        let source = """
            with timeout of 2 seconds
                tell application id "com.apple.VoiceOver" to tell vo cursor to move \(scriptDirection)
            end timeout
            """
        var failure: NSDictionary?
        let script = NSAppleScript(source: source)
        guard script?.executeAndReturnError(&failure) != nil else {
            throw ObservationError(
                message: failure?[NSAppleScript.errorMessage] as? String
                    ?? "Could not move the VoiceOver cursor.")
        }
    }
}

@MainActor
enum VoiceOverDesktop {
    static func requireAccessibility(prompt: Bool = false) throws {
        let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: prompt]
        guard AXIsProcessTrustedWithOptions(options as CFDictionary) else {
            throw ObservationError(message: "Grant Accessibility access to the VoiceOver launcher.")
        }
    }

    static func foregroundWindow() throws -> ForegroundWindow {
        try requireAccessibility()
        guard let app = NSWorkspace.shared.frontmostApplication,
            app.bundleIdentifier == "com.apple.Safari"
        else { throw ForegroundWindowError() }

        let process = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(process, 0.5)
        var focused: CFTypeRef?
        guard
            AXUIElementCopyAttributeValue(process, kAXFocusedWindowAttribute as CFString, &focused)
                == .success, let focused, CFGetTypeID(focused) == AXUIElementGetTypeID(),
            let title = windowTitle(unsafeDowncast(focused, to: AXUIElement.self)), !title.isEmpty
        else { throw ForegroundWindowError() }

        var windows: CFTypeRef?
        guard
            AXUIElementCopyAttributeValue(process, kAXWindowsAttribute as CFString, &windows)
                == .success, let windows = windows as? [AXUIElement],
            windows.filter({ windowTitle($0) == title }).count == 1,
            NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier
        else { throw ForegroundWindowError() }

        return ForegroundWindow(
            bundleId: "com.apple.Safari", processId: app.processIdentifier, windowTitle: title)
    }

    static func verifyWindow(_ processId: pid_t, _ title: String) throws {
        let window = try foregroundWindow()
        guard window.processId == processId, window.windowTitle == title
        else { throw ForegroundWindowError() }
    }

    private static func windowTitle(_ window: AXUIElement) -> String? {
        AXUIElementSetMessagingTimeout(window, 0.5)
        var title: CFTypeRef?
        guard
            AXUIElementCopyAttributeValue(window, kAXTitleAttribute as CFString, &title) == .success
        else { return nil }
        return title as? String
    }
}
