import AppKit
import CoreGraphics
import Security
import XCTest

final class VoiceOverRunnerUITests: XCTestCase {
    private func testError(_ message: String) -> CocoaError {
        CocoaError(.userCancelled, userInfo: [NSLocalizedDescriptionKey: message])
    }

    private func soleWindowID(for pid: pid_t) -> CGWindowID? {
        let windows =
            CGWindowListCopyWindowInfo(
                [.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
            as? [[String: Any]]

        let windowIDs = windows?.compactMap { window -> CGWindowID? in
            guard window[kCGWindowOwnerPID as String] as? pid_t == pid,
                window[kCGWindowLayer as String] as? Int == 0
            else {
                return nil
            }

            return window[kCGWindowNumber as String] as? CGWindowID
        }

        guard windowIDs?.count == 1 else { return nil }

        return windowIDs?.first
    }

    private func loadBootstrap() throws -> RunnerBootstrap {
        let path = try XCTUnwrap(
            ProcessInfo.processInfo.environment["ACCESSLINT_VOICEOVER_BOOTSTRAP"])
        return try RunnerBootstrap.decode(Data(contentsOf: URL(fileURLWithPath: path)))
    }

    @MainActor
    func testWebKitVoiceOver() async throws {
        let bootstrap = try loadBootstrap()
        let socket = RunnerSocket(bootstrap: bootstrap)
        addTeardownBlock { socket.close() }
        try await socket.waitUntilReady()
        try await socket.report(
            "runner-started", pid: ProcessInfo.processInfo.processIdentifier,
            waitForAcknowledgement: true, stopOnCancel: true)

        let attachmentMarker = bootstrap.webKitTitleMarker

        continueAfterFailure = false

        func checkCancellation() throws {
            if socket.shouldStop {
                throw testError("The VoiceOver session ended or lost its owner.")
            }
        }

        try checkCancellation()

        let applications = NSRunningApplication.runningApplications(
            withBundleIdentifier: "org.webkit.Playwright")
        guard applications.count == 1, let app = applications.first, let bundleURL = app.bundleURL
        else {
            throw testError("Expected exactly one running headed Playwright WebKit app.")
        }

        let browser = XCUIApplication(url: bundleURL)
        if NSWorkspace.shared.frontmostApplication?.processIdentifier != app.processIdentifier {
            _ = app.activate(options: [.activateAllWindows])
            let activationDeadline = ContinuousClock.now + .seconds(5)
            while NSWorkspace.shared.frontmostApplication?.processIdentifier
                != app.processIdentifier
            {
                try checkCancellation()
                guard ContinuousClock.now < activationDeadline else {
                    throw testError("The Playwright WebKit app did not come to the foreground.")
                }
                try await Task.sleep(for: .milliseconds(50))
            }
        }

        XCTAssertTrue(
            browser.webViews.firstMatch.waitForExistence(timeout: 25),
            "Playwright WebKit did not expose a web view.")

        let windowID = try XCTUnwrap(
            soleWindowID(for: app.processIdentifier),
            "Expected a single visible Playwright WebKit window.")
        let window = browser.windows.firstMatch

        func checkTarget() throws {
            if browser.windows.count != 1 || window.webViews.count != 1 {
                throw testError("Playwright WebKit no longer has a single window and web view.")
            }

            // Check the fast native identity after the XCTest queries, immediately before dispatch.
            try checkCancellation()
            guard
                NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier,
                soleWindowID(for: app.processIdentifier) == windowID
            else {
                throw testError("The Playwright WebKit window left the foreground.")
            }
        }

        let matchDeadline = ContinuousClock.now + .seconds(10)
        let webView = window.webViews.firstMatch
        while true {
            try checkTarget()
            if window.title.contains(attachmentMarker) || window.label.contains(attachmentMarker)
                || webView.title.contains(attachmentMarker)
                || webView.label.contains(attachmentMarker)
            {
                try checkTarget()
                break
            }
            guard ContinuousClock.now < matchDeadline else {
                throw testError(
                    "The foreground WebKit window did not expose the Playwright page title.")
            }
            try await Task.sleep(for: .milliseconds(100))
        }
        try await socket.report(
            "target-matched", pid: app.processIdentifier, waitForAcknowledgement: true,
            stopOnCancel: true)

        try checkTarget()
        let workspace = NSWorkspace.shared
        let voiceover = XCUIDevice.shared.voiceOverService
        let wasEnabled = workspace.isVoiceOverEnabled

        func voiceOverProcesses() -> Set<pid_t> {
            Set(
                NSRunningApplication.runningApplications(
                    withBundleIdentifier: "com.apple.VoiceOver"
                )
                .map(\.processIdentifier))
        }

        let existingVoiceOverProcesses = voiceOverProcesses()
        var launchDeadline: ContinuousClock.Instant?
        var launchResult: Result<NSRunningApplication, any Error>?

        var sessionID: SecuritySessionId = 0
        var attributes: SessionAttributeBits = []
        let hasGraphicalSession =
            SessionGetInfo(callerSecuritySession, &sessionID, &attributes) == errSecSuccess
            && (attributes.rawValue & 0x10) != 0
        try await socket.report(
            "voiceover-owned", initiallyEnabled: wasEnabled,
            session: hasGraphicalSession ? sessionID : nil,
            waitForAcknowledgement: true, stopOnCancel: true)

        addTeardownBlock { @MainActor in
            // A LaunchServices request can still complete after the SDK cancels startup.
            if let launchDeadline {
                while launchResult == nil, ContinuousClock.now < launchDeadline {
                    try await Task.sleep(for: .milliseconds(100))
                }
            }

            let deadline = ContinuousClock.now + .seconds(5)
            var disabling = false

            while true {
                let workspaceEnabled = workspace.isVoiceOverEnabled
                let serviceEnabled = voiceover.isEnabled

                if launchDeadline != nil, !disabling, workspaceEnabled || serviceEnabled {
                    try voiceover.disable()
                    disabling = true
                } else if workspaceEnabled == wasEnabled, serviceEnabled == wasEnabled,
                    launchDeadline == nil
                        || voiceOverProcesses().isSubset(of: existingVoiceOverProcesses)
                {
                    guard launchDeadline == nil || launchResult != nil else {
                        throw self.testError("The macOS VoiceOver launch request did not settle.")
                    }

                    try await socket.report("restored", waitForAcknowledgement: true)
                    break
                }

                guard ContinuousClock.now < deadline else {
                    throw self.testError("macOS VoiceOver did not return to its initial state.")
                }

                try await Task.sleep(for: .milliseconds(100))
            }
        }

        try checkTarget()

        if !wasEnabled {
            guard !workspace.isVoiceOverEnabled, !voiceover.isEnabled else {
                throw testError("macOS VoiceOver changed state before startup.")
            }

            let configuration = NSWorkspace.OpenConfiguration()
            configuration.activates = false
            configuration.addsToRecentItems = false
            let url = URL(
                fileURLWithPath: "/System/Library/CoreServices/VoiceOver.app", isDirectory: true)
            let deadline = ContinuousClock.now + .seconds(22)
            launchDeadline = deadline

            Task { @MainActor in
                do {
                    launchResult = .success(
                        try await workspace.openApplication(at: url, configuration: configuration))
                } catch {
                    launchResult = .failure(error)
                }
            }

            do {
                while true {
                    try checkCancellation()
                    if let launchResult {
                        _ = try launchResult.get()
                        if workspace.isVoiceOverEnabled, voiceover.isEnabled { break }
                    }

                    guard ContinuousClock.now < deadline else {
                        throw testError("Timed out waiting for macOS VoiceOver to start.")
                    }

                    try await Task.sleep(for: .milliseconds(100))
                }
            } catch {
                if !socket.shouldStop {
                    try? await socket.report("enable-failed", waitForAcknowledgement: true)
                }
                throw error
            }
        }

        try checkTarget()
        guard workspace.isVoiceOverEnabled, voiceover.isEnabled else {
            throw testError("macOS VoiceOver became disabled before XCTest could attach.")
        }

        try voiceover.enable()
        try await socket.report("voiceover-settled", waitForAcknowledgement: true)

        if launchDeadline != nil {
            // Give the attached window focus in VoiceOver after its startup announcement.
            try checkTarget()
            browser.activate()
            let deadline = ContinuousClock.now + .seconds(3)

            while ContinuousClock.now < deadline {
                try checkTarget()
                let text = try? voiceover.currentSpeech().utterance
                try checkTarget()
                if let text, !text.hasPrefix("Welcome to macOS") { break }

                try await Task.sleep(for: .milliseconds(250))
            }
        }

        func speech(_ operation: () throws -> XCUIVoiceOverService.Output) throws -> String? {
            let utterance: String

            do {
                utterance = try operation().utterance
            } catch let error as XCUIVoiceOverService.Error where error.code == .noSpeech {
                return nil
            }

            let text = utterance.trimmingCharacters(in: .whitespacesAndNewlines)
            return text.isEmpty ? nil : text
        }

        try checkTarget()
        try await socket.report("ready")

        var nextSequence = 1

        while !socket.shouldStop {
            guard
                NSWorkspace.shared.frontmostApplication?.processIdentifier
                    == app.processIdentifier
            else {
                throw testError("The Playwright WebKit process left the foreground.")
            }

            guard let command = socket.takeCommand() else {
                try await Task.sleep(for: .milliseconds(50))
                continue
            }
            guard command.sequence == nextSequence else {
                throw testError("The VoiceOver command sequence was out of order.")
            }

            let operation: () throws -> XCUIVoiceOverService.Output =
                switch command.operation {
                case .read: voiceover.currentSpeech
                case .forward: voiceover.moveForward
                case .backward: voiceover.moveBackward
                case .in: voiceover.moveIn
                case .out: voiceover.moveOut
                }
            var dispatch: RunnerReply.Dispatch = .notSent
            let text: String?

            do {
                try checkTarget()
                dispatch = .unknown
                text = try speech(operation)
                dispatch = .sent
                try checkTarget()
            } catch {
                let reply = RunnerReply(
                    sequence: nextSequence, dispatch: dispatch,
                    reason: error.localizedDescription)
                try await socket.send(RunnerResponse(reply: reply))
                throw error
            }

            try await socket.send(
                RunnerResponse(reply: RunnerReply(sequence: nextSequence, speech: text)))
            nextSequence += 1
        }
    }
}
