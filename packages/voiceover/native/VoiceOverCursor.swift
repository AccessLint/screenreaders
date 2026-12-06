import AppKit
import ApplicationServices
import CoreServices
import OSLog

@MainActor
final class VoiceOverCursor {
    private struct Sample {
        let bounds: CGRect
        let element: AXUIElement
        let speech: String?
    }

    // Apple Event property code "vocu" in VoiceOver.sdef.
    private static let cursorProperty: OSType = 0x766F_6375
    private static let eventClass = AEEventClass(kAECoreSuite)
    private static let getData = AEEventID(kAEGetData)
    private static let observationTimeout = 0.25
    private static let logger = Logger(subsystem: "com.accesslint.voiceover", category: "cursor")

    private let browser: AXUIElement
    private let voiceOver: NSAppleEventDescriptor
    private let boundsProperty: NSAppleEventDescriptor
    private var previous: Sample?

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

    func observe(in window: CGRect?, speech: String?) -> RunnerReply.CursorProgress {
        let current = window.flatMap { sample(in: $0, speech: speech) }
        defer { previous = current }

        guard let previous, let current else { return .unknown }

        let sameElement = CFEqual(previous.element, current.element)
        if !sameElement, previous.bounds != current.bounds { return .changed }
        if sameElement, previous.bounds == current.bounds, let speech, speech == previous.speech {
            return .unchanged
        }
        return .unknown
    }

    private func sample(in window: CGRect, speech: String?) -> Sample? {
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

        return Sample(bounds: bounds, element: hit, speech: speech)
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
