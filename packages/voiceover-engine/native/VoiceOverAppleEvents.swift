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

    var permission: OSStatus {
        AEDeterminePermissionToAutomateTarget(
            target.aeDesc, Self.eventClass, Self.getData, false)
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
            options: [.waitForReply, .neverInteract], timeout: timeout)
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
}
