import AppKit
import Darwin

@MainActor
final class Companion: NSObject, NSApplicationDelegate {
    private let displayName = "VoiceOver Companion"
    private let statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private let status = NSMenuItem(title: "Starting…", action: nil, keyEquivalent: "")
    private let target = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    private let stop = NSMenuItem(
        title: "Stop Session", action: #selector(stopSession), keyEquivalent: "")
    private let worker = Process()
    private let control = Pipe()
    private let updates = Pipe()
    private var buffer = Data()
    private var quitting = false
    private var settingsWindow: CompanionSettingsWindow?
    private var workerReady = false
    private var connectionAvailable = false
    private var connected = false
    private var connectedStatus = "Pair this Mac with your AccessLint workspace."
    private var hasAccess = false
    func applicationDidFinishLaunching(_ notification: Notification) {
        if let url = Bundle.main.url(forResource: "AccessLintMenuBar", withExtension: "svg"),
            let logo = NSImage(contentsOf: url)
        {
            logo.isTemplate = true
            statusItem.button?.image = logo
            statusItem.button?.imagePosition = .imageLeading
        }
        if let button = statusItem.button {
            if button.image == nil { button.title = displayName }
            button.toolTip = displayName
            button.setAccessibilityLabel(displayName)
        }

        let menu = NSMenu()
        menu.autoenablesItems = false
        status.isEnabled = false
        target.isEnabled = false
        target.isHidden = true
        stop.isEnabled = false
        stop.target = self
        for item in [status, target, .separator(), stop, .separator()] {
            menu.addItem(item)
        }
        menu.addItem(withTitle: "Settings…", action: #selector(showSettings), keyEquivalent: ",")
            .target = self
        menu.addItem(
            withTitle: "Quit", action: #selector(NSApplication.terminate(_:)),
            keyEquivalent: "q")
        statusItem.menu = menu

        guard let node = Bundle.main.url(forAuxiliaryExecutable: "node"),
            FileManager.default.isExecutableFile(atPath: node.path),
            let resources = Bundle.main.resourceURL
        else {
            status.title = "Bundled Node.js is missing. Reinstall VoiceOver Companion."
            updateSettings()
            return
        }

        worker.executableURL = node
        worker.arguments = [
            resources.appending(
                path: "node_modules/@accesslint/voiceover-engine/lib/companion-worker.js"
            )
            .path,
            Bundle.main.bundleURL.resolvingSymlinksInPath().path,
        ]
        worker.standardInput = control
        worker.standardOutput = updates
        worker.standardError = FileHandle.nullDevice
        updates.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let bytes = handle.availableData
            guard !bytes.isEmpty else {
                handle.readabilityHandler = nil
                return
            }
            DispatchQueue.main.async { self?.receive(bytes) }
        }
        worker.terminationHandler = { [weak self] _ in
            // AppKit runs a modal loop while waiting for a deferred termination reply.
            RunLoop.main.perform(inModes: [.common, .modalPanel]) {
                MainActor.assumeIsolated { self?.workerExited() }
            }
        }

        do {
            try worker.run()
        } catch {
            workerExited()
        }
    }

    private func receive(_ bytes: Data) {
        buffer.append(bytes)
        while let newline = buffer.firstIndex(of: 10) {
            let line = Data(buffer[..<newline])
            buffer.removeSubrange(...newline)
            if let event = try? JSONDecoder().decode(WorkerEvent.self, from: line) {
                update(event)
            }
        }
    }

    private func update(_ event: WorkerEvent) {
        if let text = event.status {
            status.title = text
            target.title = event.target ?? ""
            target.isHidden = event.target == nil
            stop.isEnabled = event.active == true
        }
        if event.ready == true {
            workerReady = worker.isRunning
        }

        if let active = event.accessActive {
            hasAccess = active
        }
        if let text = event.connectedStatus {
            connectedStatus = text
        }
        if let available = event.connectionAvailable {
            connectionAvailable = available
        }
        if let enabled = event.connected {
            connected = enabled
        }
        if let code = event.pairingCode {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(code, forType: .string)
            if let settings = URL(string: "https://app.accesslint.com/settings/voiceover_workers") {
                NSWorkspace.shared.open(settings)
            }
        }
        updateSettings()

        if let token = event.access {
            let command = "export ACCESSLINT_VOICEOVER_COMPANION=\(token)"
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(command, forType: .string)
        }
    }

    private func send(_ message: String) {
        guard worker.isRunning else { return }
        try? control.fileHandleForWriting.write(contentsOf: Data((message + "\n").utf8))
    }

    @objc private func copyAccess() {
        if workerReady { send("authorize") }
    }

    @objc private func showSettings() {
        if settingsWindow == nil {
            settingsWindow = CompanionSettingsWindow(
                title: "\(displayName) Settings", target: self, copySDK: #selector(copyAccess),
                revoke: #selector(revokeAccess),
                connect: #selector(connectMac))
        }
        updateSettings()
        NSApplication.shared.activate()
        settingsWindow?.makeKeyAndOrderFront(nil)
    }

    private func updateSettings() {
        guard let settingsWindow else { return }
        let hasCurrentAccess = hasAccess || connected
        let accessStatus =
            if !workerReady {
                status.title
            } else if hasCurrentAccess {
                "Access is active. Revoking it stops any running session."
            } else {
                "No SDK or hosted MCP access is active."
            }
        settingsWindow.update(
            canCopySDK: workerReady,
            canRevokeAccess: workerReady && hasCurrentAccess,
            accessStatus: accessStatus)
        settingsWindow.updateConnection(
            ready: workerReady && connectionAvailable, connected: connected, status: connectedStatus
        )
    }

    @objc private func connectMac() { send(connected ? "disconnect-mac" : "connect-mac") }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool)
        -> Bool
    {
        showSettings()
        return true
    }

    @objc private func revokeAccess() {
        send("revoke")
    }

    @objc private func stopSession() { send("stop") }

    private func workerExited() {
        updates.fileHandleForReading.readabilityHandler = nil
        workerReady = false
        hasAccess = false
        connected = false
        connectionAvailable = false
        connectedStatus = "Hosted MCP is unavailable while the companion is stopped."
        target.isHidden = true
        if stop.isEnabled {
            status.title = "Cleanup unverified. Check the desktop lock."
        } else {
            status.title = "Companion stopped"
        }
        stop.isEnabled = false
        updateSettings()

        if quitting {
            NSApplication.shared.reply(toApplicationShouldTerminate: true)
        }
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard worker.isRunning else { return .terminateNow }
        quitting = true
        send("quit")
        return .terminateLater
    }
}

private struct WorkerEvent: Decodable {
    var ready: Bool?
    var status: String?
    var target: String?
    var active: Bool?
    var access: String?
    var accessActive: Bool?
    var connectedStatus: String?
    var pairingCode: String?
    var connectionAvailable: Bool?
    var connected: Bool?
}

MainActor.assumeIsolated {
    let app = NSApplication.shared
    let companion = Companion()
    app.delegate = companion
    signal(SIGTERM, SIG_IGN)
    signal(SIGPIPE, SIG_IGN)
    let terminate = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
    terminate.setEventHandler { NSApplication.shared.terminate(nil) }
    terminate.resume()
    withExtendedLifetime((companion, terminate)) { app.run() }
}
