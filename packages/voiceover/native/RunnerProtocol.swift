import Foundation

struct RunnerBootstrap: Decodable {
    let version: Int
    let endpoint: URL
    let credential: String
    let webKitTitleMarker: String

    static func decode(_ data: Data) throws -> Self {
        let bootstrap = try JSONDecoder().decode(Self.self, from: data)
        guard bootstrap.version == 4,
            bootstrap.endpoint.scheme == "ws", bootstrap.endpoint.host == "127.0.0.1",
            !bootstrap.webKitTitleMarker.isEmpty
        else {
            throw DecodingError.dataCorrupted(
                .init(codingPath: [], debugDescription: "Invalid VoiceOver runner bootstrap."))
        }

        return bootstrap
    }
}

struct RunnerCommand: Decodable {
    enum Operation: String, Decodable {
        case read, forward, backward, `in`, out
    }

    let sequence: Int
    let operation: Operation
}

struct RunnerReply: Encodable {
    enum Dispatch: String, Encodable {
        case sent
        case notSent = "not-sent"
        case unknown
    }

    let sequence: Int
    let dispatch: Dispatch
    let speech: String?
    let reason: String?

    init(sequence: Int, speech: String?) {
        self.sequence = sequence
        dispatch = .sent
        self.speech = speech
        reason = nil
    }

    init(sequence: Int, dispatch: Dispatch, reason: String) {
        self.sequence = sequence
        self.dispatch = dispatch
        speech = nil
        self.reason = reason
    }
}

struct RunnerEvent: Encodable {
    let kind = "event"
    let event: String
    var pid: pid_t? = nil
    var initiallyEnabled: Bool? = nil
    var session: UInt32? = nil
}

struct RunnerResponse: Encodable {
    let kind = "reply"
    let reply: RunnerReply
}
