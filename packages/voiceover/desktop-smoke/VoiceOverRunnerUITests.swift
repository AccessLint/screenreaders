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
        defer { _ = launchedApp.terminate() }
        XCTAssertTrue(safari.wait(for: .runningForeground, timeout: 20))
        print("SAFARI foreground pid=\(launchedApp.processIdentifier)")

        let standard = safari.buttons["Standard delivery"].firstMatch
        XCTAssertTrue(standard.waitForExistence(timeout: 20), "Safari did not expose the fixture button.")
        let window = safari.windows.containing(.button, identifier: "Standard delivery").firstMatch
        XCTAssertTrue(window.exists)

        let voiceOver = XCUIDevice.shared.voiceOverService
        let wasEnabled = voiceOver.isEnabled
        var transcript: [String] = []
        func record(_ line: String) {
            transcript.append(line)
            print(line)
        }

        defer {
            do {
                if !wasEnabled, voiceOver.isEnabled {
                    try voiceOver.disable()
                }
                record("VOICEOVER restored=\(voiceOver.isEnabled == wasEnabled) enabled=\(voiceOver.isEnabled)")
                XCTAssertEqual(voiceOver.isEnabled, wasEnabled)
            } catch {
                record("VOICEOVER restoration failed: \(error)")
                XCTFail("VoiceOver restoration failed: \(error)")
            }

            let attachment = XCTAttachment(string: transcript.joined(separator: "\n"))
            attachment.name = "Desktop VoiceOver transcript"
            attachment.lifetime = .keepAlways
            add(attachment)
        }

        record("VOICEOVER initiallyEnabled=\(wasEnabled)")
        if !wasEnabled { try voiceOver.enable() }
        XCTAssertTrue(voiceOver.isEnabled)

        func requireTarget() throws {
            guard safari.state == .runningForeground,
                  NSWorkspace.shared.frontmostApplication?.processIdentifier == launchedApp.processIdentifier,
                  window.exists else {
                throw CocoaError(.userCancelled, userInfo: [
                    NSLocalizedDescriptionKey: "Safari or the fixture window lost focus."
                ])
            }
        }

        func speak(_ name: String, _ operation: () throws -> XCUIVoiceOverService.Output) throws -> String? {
            try requireTarget()
            let utterance: String?
            do {
                utterance = try operation().utterance
            } catch {
                let nativeError = error as NSError
                record("SPEECH \(name): \(nativeError.domain) \(nativeError.code) \(nativeError.localizedDescription)")
                guard (error as? XCUIVoiceOverService.Error)?.code == .noSpeech else {
                    throw error
                }
                try requireTarget()
                return nil
            }
            try requireTarget()
            record("SPEECH \(name): \(utterance ?? "")")
            return utterance
        }

        var heardStandard = false
        var heardExpressAfterStandard = false
        var utterance = try speak("observe", voiceOver.currentSpeech)
        for _ in 0..<12 {
            if utterance?.localizedCaseInsensitiveContains("Standard delivery") == true {
                heardStandard = true
            }
            if heardStandard, utterance?.localizedCaseInsensitiveContains("Express delivery") == true {
                heardExpressAfterStandard = true
                break
            }
            utterance = try speak("next", voiceOver.moveForward)
        }
        XCTAssertTrue(heardExpressAfterStandard, "Expected Standard delivery followed by Express delivery.")
        let previous = try speak("previous", voiceOver.moveBackward)
        XCTAssertTrue(previous?.localizedCaseInsensitiveContains("Standard delivery") == true)

        try requireTarget()
        standard.click()
        XCTAssertTrue(safari.staticTexts["Standard selected"].firstMatch.waitForExistence(timeout: 5))
    }
}
