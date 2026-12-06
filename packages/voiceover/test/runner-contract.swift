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
                accepted = (try? RunnerBootstrap.decode(data)) != nil
            case .command:
                accepted = (try? decoder.decode(RunnerCommand.self, from: data)) != nil
            case .reply:
                continue
            }

            precondition(
                accepted == fixture.valid, "Unexpected \(fixture.kind) validation: \(fixture.label)"
            )
        }

        let replies = [
            "speech": RunnerReply(sequence: 1, speech: "Heading"),
            "silence": RunnerReply(sequence: 2, speech: nil),
            "dispatch confirmed before scope loss": RunnerReply(
                sequence: 3, dispatch: .sent, reason: "Window changed"),
            "delivery unknown": RunnerReply(sequence: 4, dispatch: .unknown, reason: "Lost runner"),
            "dispatch refused": RunnerReply(
                sequence: 5, dispatch: .notSent, reason: "Target closed"),
        ]

        let frames = Frames(
            replies: replies.mapValues { RunnerResponse(reply: $0) },
            ownership: RunnerEvent(event: "voiceover-owned", initiallyEnabled: false, session: 3))
        print(String(decoding: try encoder.encode(frames), as: UTF8.self))
    }
}
