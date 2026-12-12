import AppKit
import ApplicationServices
import CoreServices
import OSLog

@MainActor
final class VoiceOverCursor {
    struct Sample {
        let bounds: CGRect
        let element: AXUIElement
    }

    private let sample: ((CGRect) -> Sample?)?
    private var previousSample: (cursor: Sample, speech: String?)?
    private var previousForwardSpeech: String?

    convenience init(browserPID: pid_t, voiceOverBundleIdentifier: String) {
        let sampler = VoiceOverCursorSampler(
            browserPID: browserPID, voiceOverBundleIdentifier: voiceOverBundleIdentifier)
        self.init(sample: sampler.map { $0.sample(in:) })
    }

    init(sample: ((CGRect) -> Sample?)?) {
        self.sample = sample
    }

    func observe(
        _ operation: RunnerCommand.Operation, in window: @autoclosure () -> CGRect?, speech: String?
    ) -> RunnerReply.CursorObservation? {
        let current = sample.flatMap { sampler in window().flatMap(sampler) }
        let previous = previousSample
        previousSample = current.map { (cursor: $0, speech: speech) }

        // A read can refresh the native sample while preserving the last forward move's speech.
        guard operation != .read else { return nil }
        defer { previousForwardSpeech = operation == .forward ? speech : nil }

        if let previous, let current {
            let sameElement = CFEqual(previous.cursor.element, current.element)
            let sameBounds = previous.cursor.bounds == current.bounds
            if !sameElement, !sameBounds {
                return .init(progress: .changed, source: .cursorSample)
            }
            if sameElement, sameBounds, let speech, speech == previous.speech {
                return .init(progress: .unchanged, source: .cursorSample)
            }
        }

        guard operation == .forward || operation == .backward,
            let speech, let previousForwardSpeech
        else { return .unknown }

        if speech.utf16.elementsEqual(previousForwardSpeech.utf16) {
            return .init(progress: .unchanged, source: .speech)
        }
        return operation == .backward ? .init(progress: .changed, source: .speech) : .unknown
    }
}

@MainActor
private struct VoiceOverCursorSampler {
    private static let observationTimeout = 0.25
    private static let logger = Logger(subsystem: "com.accesslint.voiceover", category: "cursor")

    private let browser: AXUIElement
    private let voiceOver: VoiceOverAppleEvents
    private let boundsProperty: NSAppleEventDescriptor

    init?(browserPID: pid_t, voiceOverBundleIdentifier: String) {
        guard AXIsProcessTrusted() else {
            Self.logger.debug(
                "Cursor sampling unavailable because the runner lacks accessibility access.")
            return nil
        }

        guard
            let voiceOver = NSRunningApplication.runningApplications(
                withBundleIdentifier: voiceOverBundleIdentifier
            ).first
        else { return nil }

        let events = VoiceOverAppleEvents(processIdentifier: voiceOver.processIdentifier)
        guard
            events.permission() == noErr,
            let cursor = VoiceOverAppleEvents.property(VoiceOverAppleEvents.voiceOverCursor),
            let bounds = VoiceOverAppleEvents.property(OSType(pBounds), of: cursor)
        else { return nil }

        let browser = AXUIElementCreateApplication(browserPID)
        guard AXUIElementSetMessagingTimeout(browser, Float(Self.observationTimeout)) == .success
        else { return nil }

        self.browser = browser
        self.voiceOver = events
        self.boundsProperty = bounds
    }

    func sample(in window: CGRect) -> VoiceOverCursor.Sample? {
        guard
            let value = try? voiceOver.read(boundsProperty, timeout: Self.observationTimeout),
            let bounds = VoiceOverAppleEvents.decodeBounds(value)
        else {
            Self.logger.debug("VoiceOver returned no usable cursor bounds.")
            return nil
        }
        guard window.contains(bounds) else {
            Self.logger.debug("The VoiceOver cursor bounds are outside the matched window.")
            return nil
        }

        var hit: AXUIElement?
        guard
            AXUIElementCopyElementAtPosition(browser, Float(bounds.midX), Float(bounds.midY), &hit)
                == .success,
            let hit
        else {
            Self.logger.debug("The browser returned no accessibility hit at the VoiceOver cursor.")
            return nil
        }

        return .init(bounds: bounds, element: hit)
    }
}
