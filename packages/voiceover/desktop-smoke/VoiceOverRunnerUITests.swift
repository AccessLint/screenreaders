import AppKit
import XCTest

final class VoiceOverRunnerUITests: XCTestCase {
    @MainActor
    func testSafariSpeech() async throws {
        try XCTSkipUnless(
            ProcessInfo.processInfo.environment["ACCESSLINT_DESKTOP_SMOKE"] == "1",
            "Set TEST_RUNNER_ACCESSLINT_DESKTOP_SMOKE=1 and start the fixture server to run this test."
        )
        continueAfterFailure = false

        let bundleID = "com.apple.Safari"
        let safari = XCUIApplication(bundleIdentifier: bundleID)
        XCTAssertEqual(safari.state, .notRunning, "Close Safari before starting this smoke test.")
        let appURL = try XCTUnwrap(NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleID))
        let fixture = try XCTUnwrap(URL(string: "http://127.0.0.1:8769/fixture.html"))
        let launchedApp = try await NSWorkspace.shared.open(
            [fixture],
            withApplicationAt: appURL,
            configuration: NSWorkspace.OpenConfiguration()
        )
        addTeardownBlock { @MainActor in _ = launchedApp.terminate() }
        XCTAssertTrue(safari.wait(for: .runningForeground, timeout: 20))
        print("SAFARI foreground pid=\(launchedApp.processIdentifier)")

        func requireTarget() throws {
            guard NSWorkspace.shared.frontmostApplication?.processIdentifier == launchedApp.processIdentifier else {
                throw CocoaError(.userCancelled, userInfo: [
                    NSLocalizedDescriptionKey: "The launched Safari process left the foreground."
                ])
            }
        }

        let address = safari.textFields["Bluejay"].firstMatch
        XCTAssertTrue(address.waitForExistence(timeout: 20), "Safari did not expose the fixture field.")
        try requireTarget()
        address.click()

        let voiceOver = XCUIDevice.shared.voiceOverService
        let wasEnabled = voiceOver.isEnabled
        addTeardownBlock { @MainActor in
            if !wasEnabled, voiceOver.isEnabled {
                try voiceOver.disable()
            }
            print("VOICEOVER restored=\(voiceOver.isEnabled == wasEnabled) enabled=\(voiceOver.isEnabled)")
            XCTAssertEqual(voiceOver.isEnabled, wasEnabled)
        }

        print("VOICEOVER initiallyEnabled=\(wasEnabled)")
        try requireTarget()
        if !wasEnabled { try voiceOver.enable() }
        XCTAssertTrue(voiceOver.isEnabled)

        func speak(_ name: String, _ operation: () throws -> XCUIVoiceOverService.Output) throws -> String? {
            try requireTarget()
            let utterance: String?
            do {
                utterance = try operation().utterance
            } catch {
                let nativeError = error as NSError
                print("SPEECH \(name): \(nativeError.domain) \(nativeError.code) \(nativeError.localizedDescription)")
                let noSpeech = (error as? XCUIVoiceOverService.Error)?.code == .noSpeech
                let timedOut = nativeError.domain == "com.apple.dt.XCTest.XCTFuture" && nativeError.code == 1000
                guard noSpeech || timedOut else {
                    throw error
                }
                try requireTarget()
                return nil
            }
            try requireTarget()
            print("SPEECH \(name): \(utterance ?? "")")
            return utterance
        }

        let expectedSpeech = "Bluejay"
        var utterance = try speak("observe", voiceOver.currentSpeech)
        var enteredWindow = false
        for _ in 0..<6 {
            if let utterance, utterance.localizedCaseInsensitiveContains(expectedSpeech) {
                print("FIXTURE speech confirmed: \(utterance)")
                return
            }
            if utterance?.localizedCaseInsensitiveContains(" window") == true, !enteredWindow {
                enteredWindow = true
                utterance = try speak("enter window", voiceOver.moveIn)
            } else if utterance?.localizedCaseInsensitiveContains("end of main") == true {
                utterance = try speak("previous", voiceOver.moveBackward)
            } else {
                utterance = try speak("next", voiceOver.moveForward)
            }
            if utterance == nil {
                utterance = try speak("observe after failure", voiceOver.currentSpeech)
            }
        }
        XCTAssertTrue(
            utterance?.localizedCaseInsensitiveContains(expectedSpeech) == true,
            "VoiceOver did not announce the Safari fixture label or heading."
        )
    }
}
