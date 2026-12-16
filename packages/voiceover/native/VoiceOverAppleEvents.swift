import CoreServices
import Foundation

struct VoiceOverAppleEvents {
    // Apple Event property code "vocu" in VoiceOver.sdef.
    static let voiceOverCursor: OSType = 0x766F_6375
    private static let eventClass = AEEventClass(kAECoreSuite)
    private static let getData = AEEventID(kAEGetData)

    private let target: NSAppleEventDescriptor

    init(processIdentifier: pid_t) {
        target = NSAppleEventDescriptor(processIdentifier: processIdentifier)
    }

    func permission(askUserIfNeeded: Bool = false) -> OSStatus {
        AEDeterminePermissionToAutomateTarget(
            target.aeDesc, Self.eventClass, Self.getData, askUserIfNeeded)
    }

    func read(_ property: NSAppleEventDescriptor, timeout: TimeInterval) throws
        -> NSAppleEventDescriptor
    {
        let request = NSAppleEventDescriptor(
            eventClass: Self.eventClass, eventID: Self.getData, targetDescriptor: target,
            returnID: AEReturnID(kAutoGenerateReturnID),
            transactionID: AETransactionID(kAnyTransactionID))
        request.setParam(property, forKeyword: AEKeyword(keyDirectObject))

        let reply = try request.sendEvent(
            options: [
                .waitForReply, .neverInteract, .init(rawValue: UInt(kAEDoNotPromptForUserConsent)),
            ],
            timeout: timeout)
        if let status = reply.paramDescriptor(forKeyword: AEKeyword(keyErrorNumber))?.int32Value,
            status != noErr
        {
            let description = reply.paramDescriptor(forKeyword: AEKeyword(keyErrorString))?
                .stringValue
            throw NSError(
                domain: NSOSStatusErrorDomain, code: Int(status),
                userInfo: description.map { [NSLocalizedDescriptionKey: $0] })
        }

        guard let value = reply.paramDescriptor(forKeyword: AEKeyword(keyDirectObject)) else {
            throw CocoaError(.coderValueNotFound)
        }

        return value
    }

    static func property(
        _ code: OSType, of container: NSAppleEventDescriptor = .null()
    ) -> NSAppleEventDescriptor? {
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
