import AppKit
import CoreImage
import CoreServices
import Foundation
@preconcurrency import ScreenCaptureKit

private struct VoiceOverObservation: Encodable {
    let phrase: String
    let voiceOverCursor: String
    let keyboardCursor: String
}

private struct ObserverReply: Encodable {
    let code: Int32
    let output: String
}

private enum GuestPermission: String {
    case automation
    case accessibility
    case voiceOverAppleScript = "voiceover-applescript"
    case screenRecording = "screen-recording"
}

@main
@MainActor
private enum ObserveVoiceOver {
    private static let lastPhrase: OSType = 0x6C61_7072
    private static let phraseContent: OSType = 0x6C70_7478
    private static let keyboardCursor: OSType = 0x6B62_6375
    private static let textUnderCursor: OSType = 0x766F_7478
    private static let missingValue: OSType = 0x6D73_6E67

    static func main() async {
        let reply = CommandLine.arguments.dropFirst().first == "--reply"
        var output = Data()
        var code: Int32 = 0
        do {
            let arguments = Array(CommandLine.arguments.dropFirst(reply ? 2 : 1))
            switch arguments.first {
            case "verify":
                _ = try observe(voiceOverEvents())
            case "permissions", "permissions-preview":
                let preview = arguments.first == "permissions-preview"
                let request = arguments.dropFirst().first.flatMap(GuestPermission.init(rawValue:))
                guard arguments.count == (request == nil ? 1 : 2),
                    preview || request != .screenRecording
                else { throw ObservationError(message: "Invalid guest permission request.") }
                let next = try await nextPermission(request: request, preview: preview)
                output = Data((next?.rawValue ?? "verified").utf8)
            case "preflight", "authorize":
                let prompt = arguments.first == "authorize"
                let pid = try voiceOverPID()
                let permission = await automationPermission(for: pid, prompt: prompt)
                try requirePermission(permission)
                try VoiceOverDesktop.requireAccessibility(prompt: prompt)
            case "preflight-preview", "authorize-preview":
                let prompt = arguments.first == "authorize-preview"
                guard hasScreenRecording(prompt: prompt) else {
                    throw ObservationError(
                        message: "Grant the observer Screen Recording in this guest and retry.")
                }
            case "preview":
                guard (3...4).contains(arguments.count), let processId = pid_t(arguments[1])
                else { throw ObservationError(message: "Provide the Safari PID and window title.") }
                let menu = arguments.count == 4 ? CGWindowID(arguments[3]) : nil
                output = try await preview(processId, arguments[2], menu)
            case "window":
                let bundleId = arguments.count == 2 ? arguments[1] : "com.apple.Safari"
                let window = try VoiceOverDesktop.foregroundWindow(bundleId: bundleId)
                output = try JSONEncoder().encode(window)
            case "sample":
                guard (3...4).contains(arguments.count), let processId = pid_t(arguments[1])
                else { throw ObservationError(message: "Provide the target PID and window title.") }
                let bundleId = arguments.count == 4 ? arguments[3] : "com.apple.Safari"
                let events = try voiceOverEvents()
                try VoiceOverDesktop.verifyWindow(processId, arguments[2], bundleId: bundleId)
                let sample = try observe(events)
                try VoiceOverDesktop.verifyWindow(processId, arguments[2], bundleId: bundleId)
                output = try JSONEncoder().encode(sample)
            case "move":
                guard (4...5).contains(arguments.count),
                    let command = VoiceOverCursorCommand(rawValue: arguments[1]),
                    command != .activate, let processId = pid_t(arguments[2])
                else {
                    throw ObservationError(message: "Provide a move, target PID, and window title.")
                }
                let bundleId = arguments.count == 5 ? arguments[4] : "com.apple.Safari"
                try send(
                    command, processId: processId, title: arguments[3], reply: reply,
                    bundleId: bundleId)
            case "activate":
                guard arguments.count == 3, let processId = pid_t(arguments[1])
                else { throw ObservationError(message: "Provide the Safari PID and window title.") }
                try send(.activate, processId: processId, title: arguments[2], reply: reply)
            case "rotor":
                guard arguments.count == 5,
                    let command = VoiceOverRotor(rawValue: arguments[1]),
                    let processId = pid_t(arguments[2]), let window = CGWindowID(arguments[4])
                else { throw ObservationError(message: "Provide a rotor action and window.") }
                let title = arguments[3]
                let events = try voiceOverEvents()
                try VoiceOverDesktop.verifyWindow(processId, title)
                if command != .cancel {
                    try VoiceOverDesktop.requireWebItem(events, in: processId, title: title)
                }
                let menu = try await command.send(window: window) {
                    try VoiceOverDesktop.verifyWindow(processId, title)
                    try verifyRequest(reply)
                }
                output = try JSONEncoder().encode(menu)
            default:
                throw ObservationError(message: "Unknown observer command.")
            }
        } catch is MissingRotorError {
            code = 4
        } catch {
            code = error is ForegroundWindowError ? 2 : (error is WebItemError ? 3 : EXIT_FAILURE)
            output = Data("\(error.localizedDescription)\n".utf8)
        }
        if reply {
            let result = ObserverReply(code: code, output: String(decoding: output, as: UTF8.self))
            guard var data = try? JSONEncoder().encode(result) else { exit(EXIT_FAILURE) }
            data.append(0x0A)
            FileHandle.standardOutput.write(data)
        } else {
            let destination = code == 0 ? FileHandle.standardOutput : FileHandle.standardError
            destination.write(output)
        }
        exit(code)
    }

    private static func preview(_ processId: pid_t, _ title: String, _ menu: CGWindowID?)
        async throws -> Data
    {
        try VoiceOverDesktop.verifyWindow(processId, title)
        guard CGPreflightScreenCaptureAccess() else { return Data() }
        let content = try await SCShareableContent.excludingDesktopWindows(
            true, onScreenWindowsOnly: true)
        let matches = content.windows.filter {
            $0.owningApplication?.processID == processId && $0.title == title && $0.windowLayer == 0
        }
        guard matches.count == 1, let browser = matches.first,
            let display = content.displays.first(where: { $0.frame.intersects(browser.frame) })
        else { throw ForegroundWindowError() }

        let region = display.frame.intersection(browser.frame)
        let voiceOver = try voiceOverPID()
        let rotor = try menu.flatMap { try VoiceOverRotor.windows().contains($0) ? $0 : nil }
        let overlays = content.windows.filter {
            ($0.owningApplication?.processID == voiceOver || $0.windowID == rotor)
                && $0.frame.intersects(region)
        }
        let filter = SCContentFilter(display: display, including: [browser] + overlays)
        let configuration = SCStreamConfiguration()
        configuration.sourceRect = region.offsetBy(dx: -display.frame.minX, dy: -display.frame.minY)
        let scale = min(1, 960 / region.width, 720 / region.height)
        configuration.width = max(2, Int(region.width * scale))
        configuration.height = max(2, Int(region.height * scale))
        configuration.showsCursor = false
        configuration.capturesAudio = false
        configuration.ignoreShadowsDisplay = true
        configuration.includeChildWindows = false
        try VoiceOverDesktop.verifyWindow(processId, title)
        let image = try await SCScreenshotManager.captureImage(
            contentFilter: filter, configuration: configuration)
        try VoiceOverDesktop.verifyWindow(processId, title)
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
            let jpeg = CIContext().jpegRepresentation(
                of: CIImage(cgImage: image), colorSpace: space,
                options: [
                    kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: 0.7
                ])
        else { throw ObservationError(message: "Could not encode the Safari preview.") }
        return jpeg.base64EncodedData()
    }

    private static func send(
        _ command: VoiceOverCursorCommand, processId: pid_t, title: String, reply: Bool,
        bundleId: String = "com.apple.Safari"
    ) throws {
        let events = try voiceOverEvents()
        try VoiceOverDesktop.verifyWindow(processId, title, bundleId: bundleId)
        if command == .activate {
            try VoiceOverDesktop.requireWebItem(events, in: processId, title: title)
            try VoiceOverDesktop.verifyWindow(processId, title)
        }
        try verifyRequest(reply)
        try command.send()
    }

    private static func verifyRequest(_ reply: Bool) throws {
        if reply {
            var info = stat()
            guard fstat(STDOUT_FILENO, &info) == 0, info.st_nlink > 0 else {
                throw ObservationError(message: "The observer request was cancelled.")
            }
        }
    }

    private static func voiceOverPID() throws -> pid_t {
        let applications = NSRunningApplication.runningApplications(
            withBundleIdentifier: "com.apple.VoiceOver")
        guard let application = applications.first else {
            throw ObservationError(
                message: "VoiceOver is off. Turn it on before sampling phrases or cursors.")
        }
        guard applications.count == 1 else {
            throw ObservationError(
                message: "The running VoiceOver instance could not be identified.")
        }

        return application.processIdentifier
    }

    private static func automationPermission(for pid: pid_t, prompt: Bool) async -> OSStatus {
        await Task.detached {
            VoiceOverAppleEvents(processIdentifier: pid).permission(askUserIfNeeded: prompt)
        }.value
    }

    private static func hasScreenRecording(prompt: Bool) -> Bool {
        CGPreflightScreenCaptureAccess() || (prompt && CGRequestScreenCaptureAccess())
    }

    private static func nextPermission(request: GuestPermission?, preview: Bool) async throws
        -> GuestPermission?
    {
        let pid = try voiceOverPID()
        let status = await automationPermission(for: pid, prompt: request == .automation)
        if status == errAEEventWouldRequireUserConsent || status == errAEEventNotPermitted {
            return .automation
        }
        try requirePermission(status)
        guard VoiceOverDesktop.hasAccessibility(prompt: request == .accessibility) else {
            return .accessibility
        }
        do {
            _ = try readText(
                textUnderCursor, of: VoiceOverAppleEvents.voiceOverCursor,
                using: VoiceOverAppleEvents(processIdentifier: pid), requireValue: true)
        } catch let error as NSError where error.domain == NSOSStatusErrorDomain {
            switch error.code {
            case Int(errAEEventNotPermitted), Int(errAEEventWouldRequireUserConsent):
                return .automation
            case Int(errAEEventNotHandled), Int(errAEPrivilegeError):
                return .voiceOverAppleScript
            default:
                throw error
            }
        }
        if preview && !hasScreenRecording(prompt: request == .screenRecording) {
            return .screenRecording
        }
        return nil
    }

    private static func requirePermission(_ permission: OSStatus) throws {
        guard permission == noErr else {
            throw ObservationError(
                message: "VoiceOver Apple Events permission check failed (OSStatus \(permission)).")
        }
    }

    private static func voiceOverEvents() throws -> VoiceOverAppleEvents {
        let events = VoiceOverAppleEvents(processIdentifier: try voiceOverPID())
        try requirePermission(events.permission())
        return events
    }

    private static func observe(_ events: VoiceOverAppleEvents) throws -> VoiceOverObservation {
        return VoiceOverObservation(
            phrase: try readText(phraseContent, of: lastPhrase, using: events),
            voiceOverCursor: try readText(
                textUnderCursor, of: VoiceOverAppleEvents.voiceOverCursor, using: events),
            keyboardCursor: try readText(textUnderCursor, of: keyboardCursor, using: events))
    }

    private static func readText(
        _ property: OSType, of container: OSType, using events: VoiceOverAppleEvents,
        requireValue: Bool = false
    ) throws -> String {
        guard let object = VoiceOverAppleEvents.property(container),
            let property = VoiceOverAppleEvents.property(property, of: object)
        else {
            throw ObservationError(message: "Could not create the VoiceOver Apple Event property.")
        }

        let value = try events.read(property, timeout: 2)
        if value.descriptorType == DescType(typeNull) || value.descriptorType == missingValue
            || (value.descriptorType == DescType(typeType) && value.typeCodeValue == missingValue)
        {
            if requireValue {
                throw ObservationError(message: "VoiceOver did not return a cursor value.")
            }
            return ""
        }
        guard let text = value.stringValue else {
            throw ObservationError(message: "VoiceOver returned an invalid text value.")
        }

        return text
    }
}
