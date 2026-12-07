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
    // Apple Event property code "vocu" in VoiceOver.sdef.
    private static let cursorProperty: OSType = 0x766F_6375
    private static let eventClass = AEEventClass(kAECoreSuite)
    private static let getData = AEEventID(kAEGetData)
    private static let observationTimeout = 0.25
    private static let logger = Logger(subsystem: "com.accesslint.voiceover", category: "cursor")

    private let browser: AXUIElement
    private let voiceOver: NSAppleEventDescriptor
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

        let target = NSAppleEventDescriptor(processIdentifier: voiceOver.processIdentifier)
        guard
            AEDeterminePermissionToAutomateTarget(
                target.aeDesc, Self.eventClass, Self.getData, false)
                == noErr,
            let cursor = Self.property(Self.cursorProperty, of: .null()),
            let bounds = Self.property(OSType(pBounds), of: cursor)
        else { return nil }

        let browser = AXUIElementCreateApplication(browserPID)
        guard AXUIElementSetMessagingTimeout(browser, Float(Self.observationTimeout)) == .success
        else { return nil }

        self.browser = browser
        self.voiceOver = target
        self.boundsProperty = bounds
    }

    func sample(in window: CGRect) -> VoiceOverCursor.Sample? {
        let request = NSAppleEventDescriptor(
            eventClass: Self.eventClass, eventID: Self.getData, targetDescriptor: voiceOver,
            returnID: AEReturnID(kAutoGenerateReturnID),
            transactionID: AETransactionID(kAnyTransactionID))
        request.setParam(boundsProperty, forKeyword: AEKeyword(keyDirectObject))

        guard
            let reply = try? request.sendEvent(
                options: [.waitForReply, .neverInteract], timeout: Self.observationTimeout),
            let value = reply.paramDescriptor(forKeyword: AEKeyword(keyDirectObject)),
            let bounds = Self.decodeBounds(value)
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

    private static func property(_ code: OSType, of container: NSAppleEventDescriptor)
        -> NSAppleEventDescriptor?
    {
        let record = NSAppleEventDescriptor.record()
        record.setDescriptor(
            NSAppleEventDescriptor(typeCode: OSType(cProperty)),
            forKeyword: AEKeyword(keyAEDesiredClass))
        record.setDescriptor(
            NSAppleEventDescriptor(enumCode: OSType(formPropertyID)),
            forKeyword: AEKeyword(keyAEKeyForm))
        record.setDescriptor(
            NSAppleEventDescriptor(typeCode: code), forKeyword: AEKeyword(keyAEKeyData))
        record.setDescriptor(container, forKeyword: AEKeyword(keyAEContainer))
        return record.coerce(toDescriptorType: DescType(typeObjectSpecifier))
    }

    static func decodeBounds(_ value: NSAppleEventDescriptor) -> CGRect? {
        let left: Int
        let top: Int
        let right: Int
        let bottom: Int

        switch value.descriptorType {
        case DescType(typeAEList):
            guard value.numberOfItems == 4,
                let x1 = value.atIndex(1)?.coerce(toDescriptorType: DescType(typeSInt32)),
                let y1 = value.atIndex(2)?.coerce(toDescriptorType: DescType(typeSInt32)),
                let x2 = value.atIndex(3)?.coerce(toDescriptorType: DescType(typeSInt32)),
                let y2 = value.atIndex(4)?.coerce(toDescriptorType: DescType(typeSInt32))
            else { return nil }

            (left, top, right, bottom) = (
                Int(x1.int32Value), Int(y1.int32Value), Int(x2.int32Value), Int(y2.int32Value)
            )
        case DescType(typeQDRectangle):
            let data = value.data
            guard data.count == 4 * MemoryLayout<Int16>.size else { return nil }

            (top, left, bottom, right) = data.withUnsafeBytes { bytes in
                (
                    Int(bytes.loadUnaligned(fromByteOffset: 0, as: Int16.self)),
                    Int(bytes.loadUnaligned(fromByteOffset: 2, as: Int16.self)),
                    Int(bytes.loadUnaligned(fromByteOffset: 4, as: Int16.self)),
                    Int(bytes.loadUnaligned(fromByteOffset: 6, as: Int16.self))
                )
            }
        default:
            return nil
        }

        guard right > left, bottom > top else { return nil }
        return CGRect(x: left, y: top, width: right - left, height: bottom - top)
    }
}
