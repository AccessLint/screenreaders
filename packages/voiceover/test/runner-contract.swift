import ApplicationServices
import Foundation

@main
struct RunnerContractTest {
    struct Fixture: Decodable {
        enum Kind: String, Decodable {
            case bootstrap, command, reply
        }

        let kind: Kind
        let label: String
        let valid: Bool
        let json: String
    }

    struct Frames: Encodable {
        let replies: [String: RunnerResponse]
        let ownership: RunnerEvent
    }

    @MainActor
    static func main() throws {
        let fixtureFile = URL(fileURLWithPath: CommandLine.arguments[1])
        let decoder = JSONDecoder()
        let encoder = JSONEncoder()
        let fixtures = try decoder.decode([Fixture].self, from: Data(contentsOf: fixtureFile))

        for fixture in fixtures {
            let data = Data(fixture.json.utf8)
            let accepted: Bool

            switch fixture.kind {
            case .bootstrap:
                accepted = (try? decoder.decode(RunnerBootstrap.self, from: data)) != nil
            case .command:
                accepted = (try? decoder.decode(RunnerCommand.self, from: data)) != nil
            case .reply:
                continue
            }

            precondition(
                accepted == fixture.valid, "Unexpected \(fixture.kind) validation: \(fixture.label)"
            )
        }

        let window = CGRect(x: 0, y: 0, width: 100, height: 100)
        let bounds = CGRect(x: 0, y: 0, width: 10, height: 10)
        var sample = VoiceOverCursor.Sample(
            bounds: bounds, element: AXUIElementCreateApplication(1))
        let nativeCursor = VoiceOverCursor { _ in sample }
        _ = nativeCursor.observe(.forward, in: window, speech: "Heading")
        sample = .init(
            bounds: bounds.offsetBy(dx: 10, dy: 0), element: AXUIElementCreateApplication(2))
        let nativeChange = nativeCursor.observe(.forward, in: window, speech: "Heading")

        let speechCursor = VoiceOverCursor(sample: nil)
        let unknown = speechCursor.observe(.forward, in: window, speech: "Heading")
        _ = speechCursor.observe(.read, in: window, speech: "Current speech")
        let repeated = speechCursor.observe(.forward, in: window, speech: "Heading")
        let backward = speechCursor.observe(.backward, in: window, speech: "Previous heading")

        let replies = [
            "speech": RunnerReply(sequence: 1, speech: "Heading", cursor: nativeChange),
            "silence": RunnerReply(sequence: 2, speech: nil),
            "dispatch confirmed before scope loss": RunnerReply(
                sequence: 3, dispatch: .sent, reason: "Window changed"),
            "delivery unknown": RunnerReply(sequence: 4, dispatch: .unknown, reason: "Lost runner"),
            "dispatch refused": RunnerReply(
                sequence: 5, dispatch: .notSent, reason: "Target closed"),
            "unknown cursor progress": RunnerReply(sequence: 6, speech: "Heading", cursor: unknown),
            "repeated speech": RunnerReply(sequence: 7, speech: "Heading", cursor: repeated),
            "backward speech changed": RunnerReply(
                sequence: 8, speech: "Previous heading", cursor: backward),
            "verified window": RunnerReply(
                sequence: 9, speech: nil,
                target: .init(
                    bundleId: "com.apple.Safari", processId: 10, windowTitle: "Test window")),
        ]

        let frames = Frames(
            replies: replies.mapValues { RunnerResponse(reply: $0) },
            ownership: .voiceOverOwned(initiallyEnabled: false, session: 3))
        print(String(decoding: try encoder.encode(frames), as: UTF8.self))
    }
}
