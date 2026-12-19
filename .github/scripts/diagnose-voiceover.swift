import AppKit
import Foundation

struct ObserverReply: Decodable {
    let code: Int
    let output: String

    var result: String {
        let text = output.trimmingCharacters(in: .whitespacesAndNewlines)
        switch text {
        case "Unknown observer command.", "verified", "automation", "accessibility",
            "voiceover-applescript", "Grant Accessibility access to AccessLint VoiceOver Observer.",
            "VoiceOver is off. Turn it on before sampling phrases or cursors.",
            "The running VoiceOver instance could not be identified.",
            "VoiceOver did not return a cursor value.":
            return text
        case "":
            return "empty"
        default:
            if let range = text.range(of: #"OSStatus -?\d+"#, options: .regularExpression) {
                return String(text[range])
            }
            return "unexpected output (\(output.utf8.count) bytes)"
        }
    }
}

func now() -> TimeInterval {
    ProcessInfo.processInfo.systemUptime
}

func elapsed(_ start: TimeInterval) -> Int {
    Int((now() - start) * 1000)
}

func applications(_ identifier: String) -> [NSRunningApplication] {
    NSRunningApplication.runningApplications(withBundleIdentifier: identifier)
}

func snapshot(_ phase: String, _ start: TimeInterval) {
    let voiceOver = applications("com.apple.VoiceOver")
    let training = applications("com.apple.VoiceOverTraining")
    let observers = applications("com.accesslint.voiceover.observer")
    print(
        "\(phase) ms=\(elapsed(start)) enabled=\(NSWorkspace.shared.isVoiceOverEnabled)"
            + " voiceOver=\(voiceOver.count) ready=\(voiceOver.filter(\.isFinishedLaunching).count)"
            + " training=\(training.count) observerPIDs=\(observers.map(\.processIdentifier))"
    )
}

func waitForVoiceOver() {
    let start = now()
    snapshot("VoiceOver registration", start)
    while now() - start < 15 {
        let running = applications("com.apple.VoiceOver")
        if running.count == 1 && running[0].isFinishedLaunching
            && NSWorkspace.shared.isVoiceOverEnabled
        {
            snapshot("VoiceOver ready", start)
            return
        }
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.25))
    }
    snapshot("VoiceOver readiness timeout", start)
}

func probe(_ command: String?) throws -> ObserverReply? {
    let start = now()
    let phase = command ?? "launch"
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(
        at: directory, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    defer { try? FileManager.default.removeItem(at: directory) }
    let reply = directory.appendingPathComponent("reply")
    let errors = directory.appendingPathComponent("errors")
    try Data().write(to: reply)
    try Data().write(to: errors)
    let app = URL(
        fileURLWithPath: "packages/voiceover/native/darwin-arm64/AccessLint VoiceOver Observer.app")
    let launcher = Process()
    launcher.executableURL = URL(fileURLWithPath: "/usr/bin/open")
    launcher.arguments =
        [
            "-n", "-g", "-a", app.path, "--stdout", reply.path, "--stderr", errors.path,
            "--args", "--reply",
        ] + (command.map { [$0] } ?? [])
    try launcher.run()
    while launcher.isRunning && now() - start < 5 {
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.02))
    }
    if launcher.isRunning {
        launcher.terminate()
        snapshot("\(phase) open timeout", start)
        return nil
    }
    print("\(phase) open status=\(launcher.terminationStatus) ms=\(elapsed(start))")
    guard launcher.terminationStatus == 0 else { return nil }

    var checkpoints = [1, 5, 10]
    while now() - start < 20 {
        let data = try Data(contentsOf: reply)
        if data.last == 10 {
            let response = try JSONDecoder().decode(ObserverReply.self, from: data)
            print(
                "\(phase) reply ms=\(elapsed(start)) code=\(response.code) result=\(response.result)"
            )
            return response
        }
        if let next = checkpoints.first, now() - start >= Double(next) {
            checkpoints.removeFirst()
            snapshot("\(phase) waiting", start)
        }
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.05))
    }
    let bytes = try Data(contentsOf: reply).count
    let errorBytes = try Data(contentsOf: errors).count
    snapshot("\(phase) reply timeout stdoutBytes=\(bytes) stderrBytes=\(errorBytes)", start)
    return nil
}

let environment = ProcessInfo.processInfo.environment
guard environment["GITHUB_ACTIONS"] == "true",
    environment["GITHUB_EVENT_NAME"] == "workflow_dispatch",
    environment["GITHUB_REPOSITORY"] == "AccessLint/screen-reader-lab",
    environment["GITHUB_REF"] == "refs/heads/codex/voiceover-smoke-probe"
else { exit(2) }

waitForVoiceOver()
let launch = try probe(nil)
if launch?.code != 1 || launch?.result != "Unknown observer command." {
    print("::warning::The observer did not return the expected no-command reply.")
}
let permissions = try probe("permissions")
if permissions?.result != "verified" {
    _ = try probe("preflight")
}
