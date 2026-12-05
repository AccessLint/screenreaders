import AppKit
import XCTest

final class VoiceOverRunnerUITests: XCTestCase {
    @MainActor
    func testReadSafari() async throws {
        let environment = ProcessInfo.processInfo.environment
        let sessionPath = try XCTUnwrap(environment["ACCESSLINT_VOICEOVER_SESSION"])
        let input = try XCTUnwrap(environment["ACCESSLINT_VOICEOVER_URL"])
        let url = try XCTUnwrap(URL(string: input))
        let session = URL(fileURLWithPath: sessionPath, isDirectory: true)
        let cancelled = session.appendingPathComponent("cancel")
        continueAfterFailure = false

        func checkCancellation() throws {
            if FileManager.default.fileExists(atPath: cancelled.path) {
                throw CocoaError(.userCancelled)
            }
        }

        try checkCancellation()
        let bundleID = "com.apple.Safari"
        let safari = XCUIApplication(bundleIdentifier: bundleID)
        XCTAssertEqual(safari.state, .notRunning, "Close Safari before running voiceover open.")
        let appURL = try XCTUnwrap(NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleID))
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.createsNewApplicationInstance = true
        let app = try await NSWorkspace.shared.open([url], withApplicationAt: appURL, configuration: configuration)
        addTeardownBlock { @MainActor in _ = app.terminate() }
        XCTAssertTrue(safari.wait(for: .runningForeground, timeout: 20), "Safari did not come to the foreground.")
        XCTAssertTrue(safari.webViews.firstMatch.waitForExistence(timeout: 25), "Safari did not expose a web view.")

        func checkTarget() throws {
            try checkCancellation()
            guard NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier else {
                throw CocoaError(.userCancelled, userInfo: [
                    NSLocalizedDescriptionKey: "The launched Safari process left the foreground."
                ])
            }
        }

        try checkTarget()
        let voiceOver = XCUIDevice.shared.voiceOverService
        let wasEnabled = voiceOver.isEnabled
        addTeardownBlock { @MainActor in
            if !wasEnabled, voiceOver.isEnabled {
                try voiceOver.disable()
            }
            let restored = voiceOver.isEnabled == wasEnabled
            XCTAssertTrue(restored, "VoiceOver did not return to its initial state.")
            if restored {
                try Data().write(to: session.appendingPathComponent("restored"), options: .atomic)
            }
        }
        if !wasEnabled {
            try Data().write(to: session.appendingPathComponent("enable-attempted"), options: .atomic)
            try voiceOver.enable()
        }
        XCTAssertTrue(voiceOver.isEnabled)

        var utterances: [String] = []
        func speak(_ operation: () throws -> XCUIVoiceOverService.Output) throws -> String? {
            try checkTarget()
            let utterance: String
            do {
                utterance = try operation().utterance
            } catch {
                let failure = error as NSError
                print("VoiceOver speech unavailable (\(failure.domain) \(failure.code)): \(failure.localizedDescription)")
                let noSpeech = (error as? XCUIVoiceOverService.Error)?.code == .noSpeech
                let timedOut = failure.domain == "com.apple.dt.XCTest.XCTFuture" && failure.code == 1000
                guard noSpeech || timedOut else { throw error }
                try checkTarget()
                return nil
            }
            try checkTarget()
            let text = utterance.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty else { return nil }
            print("SPEECH: \(text)")
            utterances.append(text)
            return text
        }

        var focus = try speak(voiceOver.currentSpeech)
        var enteredWindow = false
        var enteredWebContent = false
        for _ in 0..<4 {
            let announcement = focus?.lowercased() ?? ""
            if !enteredWindow, announcement.contains(" window") {
                enteredWindow = true
                focus = try speak(voiceOver.moveIn)
            } else if !enteredWebContent, announcement.contains("web content") || announcement.contains("web area") {
                enteredWebContent = true
                focus = try speak(voiceOver.moveIn)
            } else if announcement.contains("end of main") {
                focus = try speak(voiceOver.moveBackward)
            } else {
                focus = try speak(voiceOver.moveForward)
            }
            if focus == nil {
                focus = try speak(voiceOver.currentSpeech)
            }
        }

        let data = try JSONEncoder().encode(utterances)
        try data.write(to: session.appendingPathComponent("utterances.json"), options: .atomic)
    }
}
