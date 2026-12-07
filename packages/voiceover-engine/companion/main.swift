import AppKit
import Darwin

@MainActor
final class Companion: NSObject, NSApplicationDelegate, NSMenuDelegate {
    private let displayName = "VoiceOver Companion"
    private let statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private let status = NSMenuItem(title: "Starting…", action: nil, keyEquivalent: "")
    private let target = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    private let allow = NSMenuItem(
        title: "Allow MCP Access", action: #selector(allowMCP(_:)), keyEquivalent: "")
    private let decline = NSMenuItem(
        title: "Decline MCP Access", action: #selector(declineMCP(_:)), keyEquivalent: "")
    private let approvalDivider = NSMenuItem.separator()
    private let stop = NSMenuItem(
        title: "Stop Session", action: #selector(stopSession), keyEquivalent: "")
    private let worker = Process()
    private let control = Pipe()
    private let updates = Pipe()
    private var buffer = Data()
    private var quitting = false
    private var approval: String?
    private var settingsWindow: CompanionSettingsWindow?
    private var workerReady = false
    private var connected = false
    private var connectedStatus = "Pair this Mac with your AccessLint workspace."
    private var hasAccess = false
    #if VOICEOVER_COMPANION_SMOKE
        private var printAccess = CommandLine.arguments.contains("--print-sdk-access")
    #else
        private var printAccess = false
    #endif

    func applicationDidFinishLaunching(_ notification: Notification) {
        if let url = Bundle.main.url(forResource: "AccessLintMenuBar", withExtension: "svg"),
            let logo = NSImage(contentsOf: url)
        {
            logo.isTemplate = true
            statusItem.button?.image = logo
            statusItem.button?.imagePosition = .imageLeading
        }
        updateApprovalMenu()

        let menu = NSMenu()
        menu.delegate = self
        menu.autoenablesItems = false
        status.isEnabled = false
        target.isEnabled = false
        target.isHidden = true
        stop.isEnabled = false
        for item in [allow, decline, stop] {
            item.target = self
        }
        for item in [
            status, target, .separator(), allow, decline, approvalDivider, stop, .separator(),
        ] {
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
            if printAccess {
                send("authorize")
            }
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

    private func updateApprovalMenu() {
        let pending = approval != nil
        allow.isHidden = !pending
        decline.isHidden = !pending
        approvalDivider.isHidden = !pending

        guard let button = statusItem.button else { return }
        let label = pending ? "\(displayName), MCP approval requested" : displayName
        if button.image == nil {
            button.title = pending ? "\(displayName) • MCP request" : displayName
        } else {
            button.title = pending ? "MCP request" : ""
        }
        button.toolTip = label
        button.setAccessibilityLabel(label)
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

        if let request = event.approval {
            approval = request.isEmpty ? nil : request
            updateApprovalMenu()
        }

        if let active = event.accessActive {
            hasAccess = active
        }
        if let text = event.connectedStatus {
            connectedStatus = text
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
            if printAccess {
                printAccess = false
                FileHandle.standardOutput.write(Data((command + "\n").utf8))
            } else {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(command, forType: .string)
            }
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
                copyCodex: #selector(copyMCPSetup), revoke: #selector(revokeAccess),
                connect: #selector(connectMac))
        }
        updateSettings()
        NSApplication.shared.activate()
        settingsWindow?.makeKeyAndOrderFront(nil)
    }

    private func updateSettings() {
        guard let settingsWindow else { return }
        let pendingApproval = approval != nil
        let accessStatus =
            if !workerReady {
                status.title
            } else if pendingApproval && hasAccess {
                "Access is active. MCP approval is pending in the menu bar."
            } else if pendingApproval {
                "MCP approval is pending in the menu bar."
            } else if hasAccess {
                "Access is active. Revoking it stops any running session."
            } else {
                "No SDK or MCP access is active."
            }
        settingsWindow.update(
            canCopySDK: workerReady, canCopyCodex: codexLauncher != nil,
            canRevokeAccess: workerReady && (hasAccess || pendingApproval),
            accessStatus: accessStatus)
        settingsWindow.updateConnection(
            ready: workerReady, connected: connected, status: connectedStatus)
    }

    @objc private func connectMac() { send(connected ? "disconnect-mac" : "connect-mac") }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool)
        -> Bool
    {
        showSettings()
        return true
    }

    func menuWillOpen(_ menu: NSMenu) {
        // A request can expire while the menu is open. Apply the choice to the displayed request.
        allow.representedObject = approval
        decline.representedObject = approval
    }

    private var codexLauncher: URL? {
        guard let launcher = Bundle.main.url(forAuxiliaryExecutable: "voiceover-mcp"),
            FileManager.default.isExecutableFile(atPath: launcher.path)
        else { return nil }
        return launcher
    }

    @objc private func copyMCPSetup() {
        guard let launcher = codexLauncher else { return }
        let shellArgument = launcher.path.replacingOccurrences(of: "'", with: "'\\''")
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(
            "codex mcp add voiceover_companion -- '\(shellArgument)'", forType: .string)
    }

    @objc private func allowMCP(_ sender: NSMenuItem) {
        if let id = sender.representedObject as? String { send("allow-mcp \(id)") }
    }

    @objc private func declineMCP(_ sender: NSMenuItem) {
        if let id = sender.representedObject as? String { send("decline-mcp \(id)") }
    }

    @objc private func revokeAccess() {
        send("revoke")
    }

    @objc private func stopSession() { send("stop") }

    private func workerExited() {
        updates.fileHandleForReading.readabilityHandler = nil
        approval = nil
        updateApprovalMenu()
        workerReady = false
        hasAccess = false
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
    var approval: String?
    var accessActive: Bool?
    var connectedStatus: String?
    var pairingCode: String?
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
