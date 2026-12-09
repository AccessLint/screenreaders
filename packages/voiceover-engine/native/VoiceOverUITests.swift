import AppKit
import CoreGraphics
import Security
import XCTest

final class VoiceOverRunnerUITests: XCTestCase {
    @MainActor
    func testBrowserVoiceOver() async throws {
        let bootstrap = try loadBootstrap()
        let socket = RunnerSocket(bootstrap: bootstrap)
        addTeardownBlock { socket.close() }
        try await socket.waitUntilReady()
        try await socket.sendAwaitingAcknowledgement(
            .runnerStarted(pid: ProcessInfo.processInfo.processIdentifier),
            onCancellation: .stopWaiting)

        continueAfterFailure = false
        do {
            try await driveVoiceOver(selection: bootstrap.target, socket: socket)
        } catch RunnerError.focusLost(let command) {
            try await socket.sendAwaitingAcknowledgement(
                .focusLost(command: command), onCancellation: .keepWaiting)
        }
    }

    @MainActor
    private func driveVoiceOver(selection: RunnerBootstrap.Target, socket: RunnerSocket)
        async throws
    {
        let target = try await DesktopTarget.attach(selection, socket: socket)
        let workspaceNotifications = NSWorkspace.shared.notificationCenter
        let observer = target.observeAppSwitches(workspaceNotifications)
        defer { workspaceNotifications.removeObserver(observer) }

        try await socket.sendAwaitingAcknowledgement(
            .targetMatched, onCancellation: .stopWaiting)

        try target.check(socket: socket)
        let identifierResource = try XCTUnwrap(
            Bundle(for: Self.self).url(
                forResource: "VoiceOverBundleIdentifier", withExtension: "plist"))
        let voiceOverBundleIdentifier = try PropertyListDecoder().decode(
            String.self, from: Data(contentsOf: identifierResource))
        let voiceOver = VoiceOverSession(bundleIdentifier: voiceOverBundleIdentifier)
        try await socket.sendAwaitingAcknowledgement(
            voiceOver.ownershipEvent, onCancellation: .stopWaiting)
        // XCTest runs teardown blocks in reverse order, so the socket is open during restoration.
        addTeardownBlock { @MainActor in
            try await voiceOver.restore(socket: socket)
        }

        try await voiceOver.start(in: target, socket: socket)
        try target.check(socket: socket)
        try await socket.send(RunnerEvent.ready)
        let cursor = VoiceOverCursor(
            browserPID: target.pid, voiceOverBundleIdentifier: voiceOverBundleIdentifier)
        try await runCommands(
            in: target, voiceOver: voiceOver.service, cursor: cursor, socket: socket)
    }

    private func loadBootstrap() throws -> RunnerBootstrap {
        let path = try XCTUnwrap(
            ProcessInfo.processInfo.environment["ACCESSLINT_VOICEOVER_BOOTSTRAP"])
        return try JSONDecoder().decode(
            RunnerBootstrap.self, from: Data(contentsOf: URL(fileURLWithPath: path)))
    }

    @MainActor
    private func runCommands(
        in target: DesktopTarget, voiceOver: XCUIVoiceOverService, cursor: VoiceOverCursor,
        socket: RunnerSocket
    ) async throws {
        var nextSequence = 1

        while !socket.shouldStop {
            guard let command = socket.takeCommand() else {
                try target.checkFocus()
                try await Task.sleep(for: .milliseconds(50))
                continue
            }
            guard command.sequence == nextSequence else {
                throw RunnerError.invalidMessage("The VoiceOver command sequence was out of order.")
            }

            let operation: (@MainActor () throws -> XCUIVoiceOverService.Output)? =
                switch command.operation {
                case .read: voiceOver.currentSpeech
                case .forward: voiceOver.moveForward
                case .backward: voiceOver.moveBackward
                case .in: voiceOver.moveIn
                case .out: voiceOver.moveOut
                case .scope, .recenter: nil
                }
            var dispatch: RunnerReply.Dispatch = .notSent
            let text: String?
            let observation: RunnerReply.CursorObservation?
            let window: RunnerReply.Window?

            do {
                try target.check(socket: socket)
                if command.operation == .recenter {
                    dispatch = .unknown
                    try target.moveVoiceOverToKeyboardFocus()
                    text = nil
                    observation = nil
                    window = nil
                } else if let operation {
                    dispatch = .unknown
                    text = try speech(from: operation)
                    observation = cursor.observe(
                        command.operation, in: target.cursorWindowBounds(), speech: text)
                    window = nil
                } else {
                    text = nil
                    observation = nil
                    window = try target.inputWindow()
                }
                dispatch = .sent
                try target.check(socket: socket)
            } catch RunnerError.focusLost {
                throw RunnerError.focusLost(
                    command: .init(sequence: command.sequence, dispatch: dispatch))
            } catch {
                let reply = RunnerReply(
                    sequence: nextSequence, dispatch: dispatch,
                    reason: error.localizedDescription)
                try await socket.send(RunnerResponse(reply: reply))
                throw error
            }

            try await socket.send(
                RunnerResponse(
                    reply: RunnerReply(
                        sequence: nextSequence, speech: text, cursor: observation, target: window)))
            nextSequence += 1
        }
    }

    @MainActor
    private func speech(
        from operation: @MainActor () throws -> XCUIVoiceOverService.Output
    ) throws -> String? {
        let utterance: String

        do {
            utterance = try operation().utterance
        } catch let error as XCUIVoiceOverService.Error where error.code == .noSpeech {
            return nil
        }

        let text = utterance.trimmingCharacters(in: .whitespacesAndNewlines)
        return text.isEmpty ? nil : text
    }
}

@MainActor
private final class DesktopTarget {
    private static let safariBundleIdentifier = "com.apple.Safari"

    let pid: pid_t
    private let bundleIdentifier: String
    private let app: XCUIApplication
    private let windowID: CGWindowID
    private let window: XCUIElement
    private let requiresWebView: Bool
    private var switchedApps = false

    private init(
        pid: pid_t, bundleIdentifier: String, app: XCUIApplication, windowID: CGWindowID,
        window: XCUIElement, requiresWebView: Bool
    ) {
        self.pid = pid
        self.bundleIdentifier = bundleIdentifier
        self.app = app
        self.windowID = windowID
        self.window = window
        self.requiresWebView = requiresWebView
    }

    static func attach(_ selection: RunnerBootstrap.Target, socket: RunnerSocket) async throws
        -> DesktopTarget
    {
        try socket.checkSession()
        switch selection {
        case .safari(let marker):
            return try await attachSafari(titleMarker: marker, socket: socket)
        case .application(let bundleIdentifier):
            guard let app = NSWorkspace.shared.frontmostApplication,
                app.bundleIdentifier == bundleIdentifier, let bundleURL = app.bundleURL
            else {
                throw RunnerError.targetUnavailable(
                    "Select a foreground window in \(bundleIdentifier) before opening a session.")
            }
            let target = try DesktopTarget(
                running: app, bundleIdentifier: bundleIdentifier,
                application: XCUIApplication(url: bundleURL), requiresWebView: false)
            try target.check(socket: socket)
            return target
        }
    }

    private convenience init(
        running: NSRunningApplication, bundleIdentifier: String,
        application: XCUIApplication, requiresWebView: Bool
    ) throws {
        guard let windowID = Self.targetWindowID(for: running.processIdentifier) else {
            throw RunnerError.targetUnavailable("Could not identify the foreground window.")
        }
        let window = application.windows.firstMatch
        guard window.exists else {
            throw RunnerError.targetUnavailable("The foreground app did not expose a window.")
        }
        self.init(
            pid: running.processIdentifier, bundleIdentifier: bundleIdentifier, app: application,
            windowID: windowID, window: window, requiresWebView: requiresWebView)
    }

    private static func attachSafari(titleMarker: String, socket: RunnerSocket) async throws
        -> DesktopTarget
    {
        let bundleIdentifier = safariBundleIdentifier

        let applications = NSRunningApplication.runningApplications(
            withBundleIdentifier: bundleIdentifier)
        guard applications.count == 1, let app = applications.first, let bundleURL = app.bundleURL
        else {
            throw RunnerError.targetUnavailable("Expected exactly one running Safari app.")
        }

        let browser = XCUIApplication(url: bundleURL)
        if NSWorkspace.shared.frontmostApplication?.processIdentifier != app.processIdentifier {
            _ = app.activate()
            let activationDeadline = ContinuousClock.now + .seconds(5)
            while NSWorkspace.shared.frontmostApplication?.processIdentifier
                != app.processIdentifier
            {
                try socket.checkSession()
                guard ContinuousClock.now < activationDeadline else {
                    throw RunnerError.timeout(
                        "The Safari app did not come to the foreground.")
                }
                try await Task.sleep(for: .milliseconds(50))
            }
        }

        let window = browser.windows.firstMatch
        let webView = window.webViews.firstMatch
        let pid = app.processIdentifier
        let matchDeadline = ContinuousClock.now + .seconds(25)

        // Match the WebDriver marker inside the foreground window while Safari settles.
        // An app-wide WebView query can wait on an unrelated Safari window before this check.
        while ContinuousClock.now < matchDeadline {
            try socket.checkSession()
            guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else {
                throw RunnerError.focusLost()
            }

            if let windowID = targetWindowID(for: pid), window.exists {
                try socket.checkSession()
                let matched =
                    window.title.contains(titleMarker) || window.label.contains(titleMarker)
                    || (webView.exists
                        && (webView.title.contains(titleMarker)
                            || webView.label.contains(titleMarker)))
                try socket.checkSession()

                if matched, window.webViews.count == 1, targetWindowID(for: pid) == windowID {
                    let target = DesktopTarget(
                        pid: pid, bundleIdentifier: bundleIdentifier, app: browser,
                        windowID: windowID, window: window, requiresWebView: true)
                    try socket.checkSession()
                    try target.checkFocus()
                    return target
                }
            }

            try await Task.sleep(for: .milliseconds(100))
        }

        throw RunnerError.timeout(
            "Safari did not expose the marked page in a foreground window with one web view.")
    }

    func check(socket: RunnerSocket) throws {
        try socket.checkSession()
        try checkFocus()
        guard window.exists else {
            throw RunnerError.targetUnavailable("The target window is no longer available.")
        }
        guard !requiresWebView || window.webViews.count == 1 else {
            try checkFocus()
            throw RunnerError.targetUnavailable(
                "The Safari window no longer has a single web view.")
        }

        // Check the fast native identity after the XCTest queries, immediately before dispatch.
        try socket.checkSession()
        try checkFocus()
    }

    func observeAppSwitches(_ center: NotificationCenter) -> NSObjectProtocol {
        center.addObserver(
            forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
        ) { [weak self] notification in
            guard
                let app = notification.userInfo?[NSWorkspace.applicationUserInfoKey]
                    as? NSRunningApplication
            else { return }
            let activatedPID = app.processIdentifier
            MainActor.assumeIsolated {
                if let self, activatedPID != self.pid { self.switchedApps = true }
            }
        }
    }

    func checkFocus() throws {
        guard !switchedApps, isForeground, Self.targetWindowID(for: pid) == windowID else {
            throw RunnerError.focusLost()
        }
    }

    func cursorWindowBounds() -> CGRect? {
        guard isForeground,
            let windows = CGWindowListCopyWindowInfo(.optionIncludingWindow, windowID)
                as? [[String: Any]],
            let window = windows.first,
            window[kCGWindowOwnerPID as String] as? pid_t == pid,
            let bounds = window[kCGWindowBounds as String] as? NSDictionary
        else { return nil }

        return CGRect(dictionaryRepresentation: bounds)
    }

    func inputWindow() throws -> RunnerReply.Window {
        let title = window.title
        guard !title.isEmpty else {
            throw RunnerError.targetUnavailable("The foreground window has no title.")
        }
        return .init(bundleId: bundleIdentifier, processId: pid, windowTitle: title)
    }

    func moveVoiceOverToKeyboardFocus() throws {
        try checkFocus()
        app.typeKey(.F4, modifierFlags: [.control, .option, .shift])
    }

    func reactivateSafari(socket: RunnerSocket) throws {
        try check(socket: socket)
        if bundleIdentifier == Self.safariBundleIdentifier {
            app.activate()
        }
    }

    private var isForeground: Bool {
        NSWorkspace.shared.frontmostApplication?.processIdentifier == pid
    }

    private static func targetWindowID(for pid: pid_t) -> CGWindowID? {
        let windows =
            CGWindowListCopyWindowInfo(
                [.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
            as? [[String: Any]]

        // Safari can have ordinary windows behind the isolated WebDriver window.
        return windows?.lazy.compactMap { window -> CGWindowID? in
            guard window[kCGWindowOwnerPID as String] as? pid_t == pid,
                window[kCGWindowLayer as String] as? Int == 0
            else {
                return nil
            }

            return window[kCGWindowNumber as String] as? CGWindowID
        }.first
    }
}

@MainActor
private final class VoiceOverSession {
    private enum Launch {
        case notRequested
        case pending(until: ContinuousClock.Instant)
        case finished(Result<Void, any Error>)

        var wasRequested: Bool {
            if case .notRequested = self { return false }
            return true
        }
    }

    private let workspace = NSWorkspace.shared
    let service = XCUIDevice.shared.voiceOverService
    private let bundleIdentifier: String
    private let initiallyEnabled: Bool
    private let existingProcesses: Set<pid_t>
    private var launch = Launch.notRequested

    init(bundleIdentifier: String) {
        self.bundleIdentifier = bundleIdentifier
        initiallyEnabled = workspace.isVoiceOverEnabled
        existingProcesses = Self.runningVoiceOverProcesses(bundleIdentifier: bundleIdentifier)
    }

    var ownershipEvent: RunnerEvent {
        var sessionID: SecuritySessionId = 0
        var attributes: SessionAttributeBits = []
        let hasGraphicalSession =
            SessionGetInfo(callerSecuritySession, &sessionID, &attributes) == errSecSuccess
            && attributes.contains(.sessionHasGraphicAccess)

        return .voiceOverOwned(
            initiallyEnabled: initiallyEnabled, session: hasGraphicalSession ? sessionID : nil)
    }

    func start(in target: DesktopTarget, socket: RunnerSocket) async throws {
        try target.check(socket: socket)

        if !initiallyEnabled {
            guard !workspace.isVoiceOverEnabled, !service.isEnabled else {
                throw RunnerError.voiceOverUnavailable(
                    "macOS VoiceOver changed state before startup.")
            }

            do {
                try await launchVoiceOver(in: target, socket: socket)
            } catch {
                if case RunnerError.focusLost = error {
                    throw error
                }
                if !socket.shouldStop {
                    try? await socket.sendAwaitingAcknowledgement(
                        .enableFailed, onCancellation: .keepWaiting)
                }
                throw error
            }
        }

        try target.check(socket: socket)
        guard workspace.isVoiceOverEnabled, service.isEnabled else {
            throw RunnerError.voiceOverUnavailable(
                "macOS VoiceOver became disabled before XCTest could attach.")
        }
        try service.enable()
        try await socket.sendAwaitingAcknowledgement(
            .voiceOverSettled, onCancellation: .keepWaiting)

        if launch.wasRequested {
            // XCTest's automation overlay can take the VoiceOver cursor while Safari stays foreground.
            try target.reactivateSafari(socket: socket)
            try await waitForStartupSpeech(in: target, socket: socket)
        }
    }

    func restore(socket: RunnerSocket) async throws {
        // A LaunchServices request can still complete after the SDK cancels startup.
        while case .pending(let deadline) = launch, ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(100))
        }

        let deadline = ContinuousClock.now + .seconds(5)
        var disableRequested = false

        while true {
            let workspaceEnabled = workspace.isVoiceOverEnabled
            let serviceEnabled = service.isEnabled

            if launch.wasRequested, !disableRequested, workspaceEnabled || serviceEnabled {
                try service.disable()
                disableRequested = true
            } else if workspaceEnabled == initiallyEnabled, serviceEnabled == initiallyEnabled,
                !launch.wasRequested
                    || Self.runningVoiceOverProcesses(bundleIdentifier: bundleIdentifier).isSubset(
                        of: existingProcesses)
            {
                if case .pending = launch {
                    throw RunnerError.timeout("The macOS VoiceOver launch request did not settle.")
                }

                try await socket.sendAwaitingAcknowledgement(
                    .restored, onCancellation: .keepWaiting)
                return
            }

            guard ContinuousClock.now < deadline else {
                throw RunnerError.timeout("macOS VoiceOver did not return to its initial state.")
            }
            try await Task.sleep(for: .milliseconds(100))
        }
    }

    private func launchVoiceOver(in target: DesktopTarget, socket: RunnerSocket) async throws {
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.activates = false
        configuration.addsToRecentItems = false
        let url = URL(
            fileURLWithPath: "/System/Library/CoreServices/VoiceOver.app", isDirectory: true)
        let deadline = ContinuousClock.now + .seconds(22)
        launch = .pending(until: deadline)

        Task { @MainActor in
            do {
                _ = try await workspace.openApplication(at: url, configuration: configuration)
                launch = .finished(.success(()))
            } catch {
                launch = .finished(.failure(error))
            }
        }

        while true {
            try socket.checkSession()
            try target.checkFocus()
            if case .finished(let result) = launch {
                try result.get()
                if workspace.isVoiceOverEnabled, service.isEnabled { return }
            }

            guard ContinuousClock.now < deadline else {
                throw RunnerError.timeout("Timed out waiting for macOS VoiceOver to start.")
            }
            try await Task.sleep(for: .milliseconds(100))
        }
    }

    private func waitForStartupSpeech(in target: DesktopTarget, socket: RunnerSocket) async throws {
        let clock = ContinuousClock()
        let deadline = clock.now + .seconds(3)

        while clock.now < deadline {
            try socket.checkSession()
            try target.checkFocus()
            try await clock.sleep(until: min(deadline, clock.now + .milliseconds(100)))
        }
    }

    private static func runningVoiceOverProcesses(bundleIdentifier: String) -> Set<pid_t> {
        Set(
            NSRunningApplication.runningApplications(withBundleIdentifier: bundleIdentifier)
                .map(\.processIdentifier))
    }
}
