import Foundation

@main
struct RunnerContractTest {
    struct Request: Decodable {
        let bootstrap: RunnerBootstrap
        let command: RunnerCommand
    }

    struct Frames: Encodable {
        let ownership: RunnerEvent
        let reply: RunnerResponse
    }

    static func main() throws {
        let fixtureFile = URL(fileURLWithPath: CommandLine.arguments[1])
        let request = try JSONDecoder().decode(Request.self, from: Data(contentsOf: fixtureFile))
        guard case .safari(titleMarker: "test marker") = request.bootstrap.target,
            request.command.operation == .read
        else {
            fatalError("Expected a read command for the marked Safari window.")
        }

        let frames = Frames(
            ownership: .voiceOverOwned(initiallyEnabled: false, session: 3),
            reply: RunnerResponse(
                reply: RunnerReply(sequence: request.command.sequence, speech: "Heading")))
        print(String(decoding: try JSONEncoder().encode(frames), as: UTF8.self))
    }
}
