import AppKit
import Carbon.HIToolbox

struct MissingRotorError: Error {}

@MainActor
enum VoiceOverRotor: String {
    case open, select, cancel
    case nextList = "next-list"
    case previousList = "previous-list"
    case nextItem = "next-item"
    case previousItem = "previous-item"

    private var key: Int {
        switch self {
        case .open: kVK_ANSI_U
        case .nextList: kVK_RightArrow
        case .previousList: kVK_LeftArrow
        case .nextItem: kVK_DownArrow
        case .previousItem: kVK_UpArrow
        case .select: kVK_Return
        case .cancel: kVK_Escape
        }
    }

    private static let menuLayer = 2999

    static func windows() throws -> Set<CGWindowID> {
        guard
            let windows = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID)
                as? [[String: Any]]
        else { throw ObservationError(message: "Could not inspect VoiceOver windows.") }

        let agents = NSRunningApplication.runningApplications(
            withBundleIdentifier: "com.apple.AccessibilityVisualsAgent")
        return Set(
            windows.compactMap { window in
                guard window[kCGWindowLayer as String] as? Int == menuLayer,
                    let pid = window[kCGWindowOwnerPID as String] as? pid_t,
                    agents.contains(where: { $0.processIdentifier == pid })
                else { return nil }
                return window[kCGWindowNumber as String] as? CGWindowID
            })
    }

    private func events() throws -> [CGEvent] {
        func event(_ code: Int, _ down: Bool, _ flags: CGEventFlags = []) throws -> CGEvent {
            guard
                let event = CGEvent(
                    keyboardEventSource: nil, virtualKey: CGKeyCode(code), keyDown: down)
            else { throw ObservationError(message: "Could not create a rotor key event.") }
            event.flags = flags
            return event
        }

        if self == .open {
            let modifiers: CGEventFlags = [.maskControl, .maskAlternate]
            return try [
                event(kVK_Option, true, .maskAlternate),
                event(kVK_Control, true, modifiers),
                event(key, true, modifiers),
                event(key, false, modifiers),
                event(kVK_Control, false, .maskAlternate),
                event(kVK_Option, false),
            ]
        }

        return try [event(key, true), event(key, false)]
    }

    func send(window: CGWindowID, verify: () throws -> Void) async throws -> CGWindowID? {
        let input = try events()
        try verify()
        let before = try Self.windows()
        if self == .open {
            guard window == 0, before.isEmpty else { throw MissingRotorError() }
        } else {
            guard before == [window] else { throw MissingRotorError() }
        }
        for event in input {
            event.post(tap: .cghidEventTap)
        }
        for _ in 0..<20 {
            try await Task.sleep(for: .milliseconds(50))
            let visible = try Self.windows()
            switch self {
            case .open:
                if visible.count == 1 { return visible.first }
            case .select, .cancel:
                if !visible.contains(window) { return nil }
            default:
                return visible.contains(window) ? window : nil
            }
        }
        return self == .open ? nil : window
    }
}
