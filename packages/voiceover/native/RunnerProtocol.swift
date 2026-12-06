import Foundation

struct RunnerBootstrap: Decodable {
    private static let supportedVersion = 7

    private enum CodingKeys: String, CodingKey {
        case version, endpoint, credential, titleMarker
    }

    let endpoint: URL
    let credential: String
    let titleMarker: String

    init(from decoder: any Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        guard try values.decode(Int.self, forKey: .version) == Self.supportedVersion else {
            throw DecodingError.dataCorruptedError(
                forKey: .version, in: values,
                debugDescription: "Unsupported runner protocol version.")
        }

        let address = try values.decode(String.self, forKey: .endpoint)
        guard address.wholeMatch(of: /ws:\/\/127\.0\.0\.1:[0-9]+\//) != nil,
            let endpoint = URL(string: address)
        else {
            throw DecodingError.dataCorruptedError(
                forKey: .endpoint, in: values,
                debugDescription: "Expected an IPv4 loopback WebSocket URL with a port.")
        }

        let marker = try values.decode(String.self, forKey: .titleMarker)
        guard !marker.isEmpty else {
            throw DecodingError.dataCorruptedError(
                forKey: .titleMarker, in: values,
                debugDescription: "Missing browser title marker.")
        }

        self.endpoint = endpoint
        credential = try values.decode(String.self, forKey: .credential)
        titleMarker = marker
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

    enum CursorProgress: String, Encodable {
        case changed, unchanged, unknown
    }

    enum CursorProgressSource: String, Encodable {
        case cursorSample = "cursor-sample"
        case speech
    }

    struct CursorObservation {
        static let unknown = Self(progress: .unknown, source: nil)

        let progress: CursorProgress
        let source: CursorProgressSource?
    }

    let sequence: Int
    let dispatch: Dispatch
    let speech: String?
    let reason: String?
    let cursorProgress: CursorProgress?
    let cursorProgressSource: CursorProgressSource?

    init(sequence: Int, speech: String?, cursor: CursorObservation? = nil) {
        self.sequence = sequence
        dispatch = .sent
        self.speech = speech
        reason = nil
        cursorProgress = cursor?.progress
        cursorProgressSource = cursor?.source
    }

    init(sequence: Int, dispatch: Dispatch, reason: String) {
        self.sequence = sequence
        self.dispatch = dispatch
        speech = nil
        self.reason = reason
        cursorProgress = nil
        cursorProgressSource = nil
    }
}

struct RunnerEvent: Encodable {
    private enum Name: String, Encodable {
        case runnerStarted = "runner-started"
        case targetMatched = "target-matched"
        case voiceOverOwned = "voiceover-owned"
        case voiceOverSettled = "voiceover-settled"
        case enableFailed = "enable-failed"
        case focusLost = "focus-lost"
        case restored, ready
    }

    struct InterruptedCommand: Encodable {
        let sequence: Int
        let dispatch: RunnerReply.Dispatch
    }

    let kind = "event"
    private let event: Name
    private let pid: pid_t?
    private let initiallyEnabled: Bool?
    private let session: UInt32?
    private let command: InterruptedCommand?

    var name: String { event.rawValue }

    static func runnerStarted(pid: pid_t) -> Self {
        Self(.runnerStarted, pid: pid)
    }

    static func voiceOverOwned(initiallyEnabled: Bool, session: UInt32?) -> Self {
        Self(.voiceOverOwned, initiallyEnabled: initiallyEnabled, session: session)
    }

    static func focusLost(command: InterruptedCommand?) -> Self {
        Self(.focusLost, command: command)
    }

    static let targetMatched = Self(.targetMatched)
    static let voiceOverSettled = Self(.voiceOverSettled)
    static let enableFailed = Self(.enableFailed)
    static let restored = Self(.restored)
    static let ready = Self(.ready)

    private init(
        _ event: Name, pid: pid_t? = nil, initiallyEnabled: Bool? = nil, session: UInt32? = nil,
        command: InterruptedCommand? = nil
    ) {
        self.event = event
        self.pid = pid
        self.initiallyEnabled = initiallyEnabled
        self.session = session
        self.command = command
    }
}

struct RunnerResponse: Encodable {
    let kind = "reply"
    let reply: RunnerReply
}
