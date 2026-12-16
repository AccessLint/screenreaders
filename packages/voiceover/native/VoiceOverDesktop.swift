import AppKit
@preconcurrency import ApplicationServices
import Foundation

struct ForegroundWindow: Encodable {
    let bundleId: String
    let processId: pid_t
    let windowTitle: String
}

struct ForegroundWindowError: LocalizedError {
    var errorDescription: String? { "The foreground application window could not be verified." }
}

struct ObservationError: LocalizedError {
    let message: String

    var errorDescription: String? { message }
}

struct WebItemError: LocalizedError {
    var errorDescription: String? { "Move the VoiceOver cursor to an item in the test web area." }
}

enum VoiceOverCursorCommand: String {
    case activate
    case forward, backward, out
    case inward = "in"

    private var scriptCommand: String {
        switch self {
        case .activate: "perform action"
        case .forward: "move right"
        case .backward: "move left"
        case .inward: "move into item"
        case .out: "move out of item"
        }
    }

    @MainActor
    func send() throws {
        let source = """
            with timeout of 2 seconds
                tell application id "com.apple.VoiceOver" to tell vo cursor to \(scriptCommand)
            end timeout
            """
        var failure: NSDictionary?
        let script = NSAppleScript(source: source)
        guard script?.executeAndReturnError(&failure) != nil else {
            throw ObservationError(
                message: failure?[NSAppleScript.errorMessage] as? String
                    ?? "Could not perform the VoiceOver cursor command.")
        }
    }
}

@MainActor
enum VoiceOverDesktop {
    static func hasAccessibility(prompt: Bool) -> Bool {
        let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: prompt]
        return AXIsProcessTrustedWithOptions(options as CFDictionary)
    }

    static func requireAccessibility(prompt: Bool = false) throws {
        guard hasAccessibility(prompt: prompt) else {
            throw ObservationError(
                message: "Grant Accessibility access to AccessLint VoiceOver Observer.")
        }
    }

    static func foregroundWindow(bundleId: String = "com.apple.Safari") throws -> ForegroundWindow {
        try requireAccessibility()
        guard let app = NSWorkspace.shared.frontmostApplication,
            app.bundleIdentifier == bundleId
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
            bundleId: bundleId, processId: app.processIdentifier, windowTitle: title)
    }

    static func verifyWindow(
        _ processId: pid_t, _ title: String, bundleId: String = "com.apple.Safari"
    ) throws {
        let window = try foregroundWindow(bundleId: bundleId)
        guard window.processId == processId, window.windowTitle == title
        else { throw ForegroundWindowError() }
    }

    static func requireWebItem(_ events: VoiceOverAppleEvents, in processId: pid_t, title: String)
        throws
    {
        guard let cursor = VoiceOverAppleEvents.property(VoiceOverAppleEvents.voiceOverCursor),
            let property = VoiceOverAppleEvents.property(OSType(pBounds), of: cursor),
            let value = try? events.read(property, timeout: 1),
            let bounds = VoiceOverAppleEvents.decodeBounds(value)
        else { throw WebItemError() }

        let browser = AXUIElementCreateApplication(processId)
        AXUIElementSetMessagingTimeout(browser, 0.5)
        var hit: AXUIElement?
        guard
            AXUIElementCopyElementAtPosition(browser, Float(bounds.midX), Float(bounds.midY), &hit)
                == .success,
            var item = hit
        else { throw WebItemError() }

        for _ in 0..<64 {
            var role: CFTypeRef?
            guard
                AXUIElementCopyAttributeValue(item, kAXRoleAttribute as CFString, &role) == .success
            else { throw WebItemError() }
            if role as? String == "AXWebArea" {
                var window: CFTypeRef?
                guard
                    AXUIElementCopyAttributeValue(item, kAXWindowAttribute as CFString, &window)
                        == .success,
                    let window, CFGetTypeID(window) == AXUIElementGetTypeID(),
                    windowTitle(unsafeDowncast(window, to: AXUIElement.self)) == title
                else { throw WebItemError() }
                return
            }
            var parent: CFTypeRef?
            guard
                AXUIElementCopyAttributeValue(item, kAXParentAttribute as CFString, &parent)
                    == .success,
                let parent, CFGetTypeID(parent) == AXUIElementGetTypeID()
            else { throw WebItemError() }
            item = unsafeDowncast(parent, to: AXUIElement.self)
        }
        throw WebItemError()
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
