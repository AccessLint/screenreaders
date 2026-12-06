import Foundation

struct RunnerBootstrap: Decodable {
    private static let supportedVersion = 4

    private enum CodingKeys: String, CodingKey {
        case version, endpoint, credential, webKitTitleMarker
    }

    let endpoint: URL
    let credential: String
    let webKitTitleMarker: String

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

        let marker = try values.decode(String.self, forKey: .webKitTitleMarker)
        guard !marker.isEmpty else {
            throw DecodingError.dataCorruptedError(
                forKey: .webKitTitleMarker, in: values,
                debugDescription: "Missing WebKit title marker.")
        }

        self.endpoint = endpoint
        credential = try values.decode(String.self, forKey: .credential)
        webKitTitleMarker = marker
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

    // Evidence from successive samples. A repeated observation can still hide movement within a container.
    enum CursorProgress: String, Encodable {
        case changed, unchanged, unknown
    }

    let sequence: Int
    let dispatch: Dispatch
    let speech: String?
    let reason: String?
    let cursorProgress: CursorProgress?

    init(sequence: Int, speech: String?, cursorProgress: CursorProgress? = nil) {
        self.sequence = sequence
        dispatch = .sent
        self.speech = speech
        reason = nil
        self.cursorProgress = cursorProgress
    }

    init(sequence: Int, dispatch: Dispatch, reason: String) {
        self.sequence = sequence
        self.dispatch = dispatch
        speech = nil
        self.reason = reason
        cursorProgress = nil
    }
}

struct RunnerEvent: Encodable {
    private enum Name: String, Encodable {
        case runnerStarted = "runner-started"
        case targetMatched = "target-matched"
        case voiceOverOwned = "voiceover-owned"
        case voiceOverSettled = "voiceover-settled"
        case enableFailed = "enable-failed"
        case restored, ready
    }

    let kind = "event"
    private let event: Name
    private let pid: pid_t?
    private let initiallyEnabled: Bool?
    private let session: UInt32?

    var name: String { event.rawValue }

    static func runnerStarted(pid: pid_t) -> Self {
        Self(.runnerStarted, pid: pid)
    }

    static func targetMatched(pid: pid_t) -> Self {
        Self(.targetMatched, pid: pid)
    }

    static func voiceOverOwned(initiallyEnabled: Bool, session: UInt32?) -> Self {
        Self(.voiceOverOwned, initiallyEnabled: initiallyEnabled, session: session)
    }

    static let voiceOverSettled = Self(.voiceOverSettled)
    static let enableFailed = Self(.enableFailed)
    static let restored = Self(.restored)
    static let ready = Self(.ready)

    private init(
        _ event: Name, pid: pid_t? = nil, initiallyEnabled: Bool? = nil, session: UInt32? = nil
    ) {
        self.event = event
        self.pid = pid
        self.initiallyEnabled = initiallyEnabled
        self.session = session
    }
}

struct RunnerResponse: Encodable {
    let kind = "reply"
    let reply: RunnerReply
}
