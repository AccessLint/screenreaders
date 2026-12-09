import AppKit
import CoreServices
import Foundation

private struct VoiceOverObservation: Encodable {
    let phrase: String
    let voiceOverCursor: String
    let keyboardCursor: String
}

private struct ObservationError: LocalizedError {
    let message: String

    var errorDescription: String? { message }
}

@main
private enum ObserveVoiceOver {
    private static let lastPhrase: OSType = 0x6C61_7072
    private static let phraseContent: OSType = 0x6C70_7478
    private static let keyboardCursor: OSType = 0x6B62_6375
    private static let textUnderCursor: OSType = 0x766F_7478
    private static let missingValue: OSType = 0x6D73_6E67
    private static let permissionDeniedExit: Int32 = 77

    static func main() {
        do {
            let data = try JSONEncoder().encode(observe())
            FileHandle.standardOutput.write(data)
        } catch {
            let code = (error as NSError).code
            FileHandle.standardError.write(Data("\(error.localizedDescription)\n".utf8))
            exit(
                code == Int(errAEEventNotPermitted)
                    || code == Int(errAEEventWouldRequireUserConsent)
                    ? permissionDeniedExit : EXIT_FAILURE)
        }
    }

    private static func observe() throws -> VoiceOverObservation {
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

        let events = VoiceOverAppleEvents(processIdentifier: application.processIdentifier)
        let permission = events.permission
        guard permission == noErr else {
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(permission))
        }

        return VoiceOverObservation(
            phrase: try readText(phraseContent, of: lastPhrase, using: events),
            voiceOverCursor: try readText(
                textUnderCursor, of: VoiceOverAppleEvents.voiceOverCursor, using: events),
            keyboardCursor: try readText(textUnderCursor, of: keyboardCursor, using: events))
    }

    private static func readText(
        _ property: OSType, of container: OSType, using events: VoiceOverAppleEvents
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
            return ""
        }
        guard let text = value.stringValue else {
            throw ObservationError(message: "VoiceOver returned an invalid text value.")
        }

        return text
    }
}
