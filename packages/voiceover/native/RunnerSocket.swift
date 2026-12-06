import Foundation
import Network
import Synchronization

final class RunnerSocket: Sendable {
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
                fail(error("The VoiceOver runner connection closed."))
            default:
                break
            }
        }
        connection.start(queue: DispatchQueue(label: "com.accesslint.voiceover.socket"))
    }

    var shouldStop: Bool {
        state.withLock {
            $0.cancelled || $0.failure != nil || ContinuousClock.now - $0.heartbeat >= .seconds(6)
        }
    }

    func waitUntilReady() async throws {
        try await wait("The VoiceOver WebSocket did not connect.") { $0.ready }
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

    func report(
        _ event: String, pid: pid_t? = nil, initiallyEnabled: Bool? = nil,
        session: UInt32? = nil, waitForAcknowledgement: Bool = false, stopOnCancel: Bool = false
    ) async throws {
        try await send(
            RunnerEvent(
                event: event, pid: pid, initiallyEnabled: initiallyEnabled, session: session))
        if waitForAcknowledgement {
            try await wait("The host did not acknowledge \(event).", stopOnCancel: stopOnCancel) {
                $0.acknowledgements.remove(event) != nil
            }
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
        _ timeout: String, stopOnCancel: Bool = false, until: (inout State) -> Bool
    ) async throws {
        let deadline = ContinuousClock.now + .seconds(10)
        while ContinuousClock.now < deadline {
            let done = try state.withLock {
                if let failure = $0.failure { throw failure }
                if until(&$0) { return true }
                if stopOnCancel && $0.cancelled {
                    throw error("The VoiceOver session was cancelled.")
                }
                return false
            }
            if done { return }
            try await Task.sleep(for: .milliseconds(25))
        }
        throw error(timeout)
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
                    throw error("Expected a WebSocket text message from the VoiceOver host.")
                }

                let decoder = JSONDecoder()
                let request = try decoder.decode(Request.self, from: data)
                try state.withLock {
                    switch request.kind {
                    case .ack:
                        guard let event = request.event else {
                            throw error("Missing event in VoiceOver runner acknowledgement.")
                        }
                        $0.acknowledgements.insert(event)
                    case .cancel:
                        $0.cancelled = true
                    case .command:
                        guard $0.command == nil else {
                            throw error("Overlapping commands from the VoiceOver host.")
                        }
                        $0.command = try decoder.decode(RunnerCommand.self, from: data)
                    case .heartbeat:
                        $0.heartbeat = .now
                    }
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

private func error(_ message: String) -> CocoaError {
    CocoaError(.userCancelled, userInfo: [NSLocalizedDescriptionKey: message])
}
