import AppKit
import Darwin

@MainActor
final class Companion: NSObject, NSApplicationDelegate {
    private let statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private let status = NSMenuItem(title: "Starting companion", action: nil, keyEquivalent: "")
    private let target = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    private let access = NSMenuItem(
        title: "Copy SDK Access", action: #selector(copyAccess), keyEquivalent: "")
    private let revoke = NSMenuItem(
        title: "Revoke SDK Access", action: #selector(revokeAccess), keyEquivalent: "")
    private let stop = NSMenuItem(
        title: "Stop Session", action: #selector(stopSession), keyEquivalent: "")
    private let worker = Process()
    private let control = Pipe()
    private let updates = Pipe()
    private var buffer = Data()
    private var quitting = false
    #if VOICEOVER_COMPANION_SMOKE
        private var printAccess = CommandLine.arguments.contains("--print-sdk-access")
    #else
        private var printAccess = false
    #endif

    func applicationDidFinishLaunching(_ notification: Notification) {
        statusItem.button?.title = "VoiceOver SDK"
        statusItem.button?.setAccessibilityLabel("AccessLint VoiceOver SDK")
        let menu = NSMenu()
        menu.autoenablesItems = false
        status.isEnabled = false
        target.isEnabled = false
        target.isHidden = true
        access.isEnabled = false
        revoke.isEnabled = false
        stop.isEnabled = false
        for item in [access, revoke, stop] {
            item.target = self
        }
        for item in [status, target, .separator(), access, revoke, stop, .separator()] {
            menu.addItem(item)
        }
        menu.addItem(
            withTitle: "Quit AccessLint VoiceOver", action: #selector(NSApplication.terminate(_:)),
            keyEquivalent: "q")
        statusItem.menu = menu

        guard let node = Bundle.main.object(forInfoDictionaryKey: "AccessLintNode") as? String,
            FileManager.default.isExecutableFile(atPath: node),
            let resources = Bundle.main.resourceURL
        else {
            status.title = "Node is missing. Rebuild the companion with Node 22 or newer."
            return
        }

        worker.executableURL = URL(fileURLWithPath: node)
        worker.arguments = [
            resources.appending(path: "node_modules/@accesslint/voiceover/lib/companion-worker.js")
                .path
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

    private func update(_ event: WorkerEvent) {
        if let text = event.status {
            status.title = text
            target.title = event.target ?? ""
            target.isHidden = event.target == nil
            stop.isEnabled = event.active == true
            access.isEnabled = true
        }

        if let token = event.access {
            let command = "export ACCESSLINT_VOICEOVER_COMPANION=\(token)"
            if printAccess {
                printAccess = false
                FileHandle.standardOutput.write(Data((command + "\n").utf8))
            } else {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(command, forType: .string)
            }
            revoke.isEnabled = true
        }
    }

    private func send(_ message: String) {
        guard worker.isRunning else { return }
        try? control.fileHandleForWriting.write(contentsOf: Data((message + "\n").utf8))
    }

    @objc private func copyAccess() { send("authorize") }

    @objc private func revokeAccess() {
        send("revoke")
        revoke.isEnabled = false
    }

    @objc private func stopSession() { send("stop") }

    private func workerExited() {
        updates.fileHandleForReading.readabilityHandler = nil
        access.isEnabled = false
        revoke.isEnabled = false
        target.isHidden = true
        if stop.isEnabled {
            status.title = "Companion stopped. Inspect the desktop lock for cleanup."
        } else {
            status.title = "Companion worker stopped"
        }
        stop.isEnabled = false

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
    var status: String?
    var target: String?
    var active: Bool?
    var access: String?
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
