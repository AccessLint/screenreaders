import Foundation
import Network
import Synchronization

enum RunnerError: LocalizedError {
    case cancelled
    case connectionClosed
    case missingHeartbeat
    case timeout(String)
    case invalidMessage(String)
    case focusLost(command: RunnerEvent.InterruptedCommand? = nil)
    case targetUnavailable(String)
    case voiceOverUnavailable(String)

    var errorDescription: String? {
        switch self {
        case .cancelled: "The VoiceOver session was cancelled."
        case .connectionClosed: "The VoiceOver runner connection closed."
        case .missingHeartbeat: "The VoiceOver host stopped sending heartbeats."
        case .focusLost: "The Safari automation window lost focus."
        case .timeout(let message), .invalidMessage(let message),
            .targetUnavailable(let message), .voiceOverUnavailable(let message):
            message
        }
    }
}

final class RunnerSocket: Sendable {
    enum CancellationPolicy {
        case stopWaiting
        case keepWaiting
    }

    private struct Request: Decodable {
        enum Kind: String, Decodable {
            case ack, cancel, command, heartbeat
        }

        let kind: Kind
        let event: String?
    }

    private struct State {
        var ready = false
        var failure: (any Error)?
        var cancelled = false
        var heartbeat = ContinuousClock.now
        var acknowledgements: Set<String> = []
        var command: RunnerCommand?
    }

    private let state = Mutex(State())
    private let connection: NWConnection
    // Hosted runners can pause message delivery while XCTest and VoiceOver start.
    private let heartbeatTimeout: Duration = .seconds(20)

    init(bootstrap: RunnerBootstrap) {
        let options = NWProtocolWebSocket.Options()
        options.setAdditionalHeaders([
            (name: "Authorization", value: "Bearer \(bootstrap.credential)")
        ])
        let parameters = NWParameters.tcp
        parameters.defaultProtocolStack.applicationProtocols.insert(options, at: 0)
        connection = NWConnection(to: .url(bootstrap.endpoint), using: parameters)

        connection.stateUpdateHandler = { [weak self] state in
            guard let self else { return }
            switch state {
            case .ready:
                self.state.withLock {
                    $0.ready = true
                    $0.heartbeat = .now
                }
                receive()
            case .failed(let failure), .waiting(let failure):
                fail(failure)
            case .cancelled:
                fail(RunnerError.connectionClosed)
            default:
                break
            }
        }
        connection.start(queue: DispatchQueue(label: "com.accesslint.voiceover.socket"))
    }

    var shouldStop: Bool { stopReason != nil }

    private var stopReason: (any Error)? {
        state.withLock { state in
            if let failure = state.failure { return failure }
            if state.cancelled { return RunnerError.cancelled }
            if ContinuousClock.now - state.heartbeat >= heartbeatTimeout {
                return RunnerError.missingHeartbeat
            }
            return nil
        }
    }

    func checkSession() throws {
        if let stopReason { throw stopReason }
    }

    func waitUntilReady() async throws {
        try await wait(timeoutMessage: "The VoiceOver WebSocket did not connect.") { $0.ready }
    }

    func close() {
        connection.cancel()
    }

    func takeCommand() -> RunnerCommand? {
        state.withLock {
            let command = $0.command
            $0.command = nil
            return command
        }
    }

    func sendAwaitingAcknowledgement(
        _ event: RunnerEvent, onCancellation: CancellationPolicy
    ) async throws {
        try await send(event)
        try await wait(
            timeout: .seconds(30),
            timeoutMessage: "The host did not acknowledge \(event.name).",
            onCancellation: onCancellation
        ) {
            $0.acknowledgements.remove(event.name) != nil
        }
    }

    func send(_ message: some Encodable) async throws {
        try state.withLock {
            if let error = $0.failure { throw error }
        }
        let payload = try JSONEncoder().encode(message)
        let context = NWConnection.ContentContext(
            identifier: "voiceover", metadata: [NWProtocolWebSocket.Metadata(opcode: .text)])
        try await withCheckedThrowingContinuation {
            (result: CheckedContinuation<Void, any Error>) in
            connection.send(
                content: payload, contentContext: context, isComplete: true,
                completion: .contentProcessed { failure in
                    if let failure {
                        result.resume(throwing: failure)
                    } else {
                        result.resume()
                    }
                })
        }
    }

    private func wait(
        timeout: Duration = .seconds(10), timeoutMessage: String,
        onCancellation: CancellationPolicy = .keepWaiting,
        until: (inout State) -> Bool
    ) async throws {
        let deadline = ContinuousClock.now + timeout
        while true {
            let done = try state.withLock {
                if let failure = $0.failure { throw failure }
                if until(&$0) { return true }
                if onCancellation == .stopWaiting && $0.cancelled {
                    throw RunnerError.cancelled
                }
                return false
            }
            if done { return }
            guard ContinuousClock.now < deadline else { throw RunnerError.timeout(timeoutMessage) }
            try await Task.sleep(for: .milliseconds(25))
        }
    }

    private func receive() {
        connection.receiveMessage { [weak self] data, context, _, failure in
            guard let self else { return }
            do {
                if let failure { throw failure }
                guard let data,
                    let metadata = context?.protocolMetadata(
                        definition: NWProtocolWebSocket.definition)
                        as? NWProtocolWebSocket.Metadata,
                    metadata.opcode == .text
                else {
                    throw RunnerError.invalidMessage(
                        "Expected a WebSocket text message from the VoiceOver host.")
                }

                let decoder = JSONDecoder()
                let request = try decoder.decode(Request.self, from: data)
                try state.withLock {
                    switch request.kind {
                    case .ack:
                        guard let event = request.event else {
                            throw RunnerError.invalidMessage(
                                "Missing event in VoiceOver runner acknowledgement.")
                        }
                        $0.acknowledgements.insert(event)
                    case .cancel:
                        $0.cancelled = true
                    case .command:
                        guard $0.command == nil else {
                            throw RunnerError.invalidMessage(
                                "Overlapping commands from the VoiceOver host.")
                        }
                        $0.command = try decoder.decode(RunnerCommand.self, from: data)
                    case .heartbeat:
                        break
                    }
                    // A valid host message also confirms that the session owner is alive.
                    $0.heartbeat = .now
                }
                receive()
            } catch {
                fail(error)
                close()
            }
        }
    }

    private func fail(_ failure: any Error) {
        state.withLock { $0.failure = $0.failure ?? failure }
    }
}
