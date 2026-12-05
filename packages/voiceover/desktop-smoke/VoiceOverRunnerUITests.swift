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

        let address = safari.textFields["Delivery address"].firstMatch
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

        var heardStandard = false
        var heardExpressAfterStandard = false
        var utterance = try speak("observe", voiceOver.currentSpeech)
        var enteredWindow = false
        var enteredWebArea = false
        for _ in 0..<12 {
            if utterance?.localizedCaseInsensitiveContains("Standard delivery") == true {
                heardStandard = true
            }
            if heardStandard, utterance?.localizedCaseInsensitiveContains("Express delivery") == true {
                heardExpressAfterStandard = true
                break
            }
            let focus = utterance?.lowercased() ?? ""
            if focus.contains(" window"), !enteredWindow {
                enteredWindow = true
                utterance = try speak("enter window", voiceOver.moveIn)
            } else if (focus.contains("web content") || focus.contains("web area")), !enteredWebArea {
                enteredWebArea = true
                utterance = try speak("enter web area", voiceOver.moveIn)
            } else {
                utterance = try speak("next", voiceOver.moveForward)
            }
            if utterance == nil {
                utterance = try speak("observe after failure", voiceOver.currentSpeech)
            }
        }
        XCTAssertTrue(heardExpressAfterStandard, "Expected Standard delivery followed by Express delivery.")
        let previous = try speak("previous", voiceOver.moveBackward)
        XCTAssertTrue(previous?.localizedCaseInsensitiveContains("Standard delivery") == true)

        try requireTarget()
        safari.buttons["Standard delivery"].firstMatch.click()
        XCTAssertTrue(safari.staticTexts["Standard selected"].firstMatch.waitForExistence(timeout: 5))
    }
}
