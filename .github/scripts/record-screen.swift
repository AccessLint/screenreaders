import CoreGraphics
import CoreMedia
import Foundation
import ScreenCaptureKit

private enum RecordingEvent {
    case started
    case firstFrame
    case finished
}

private struct RecordingError: LocalizedError {
    let message: String

    var errorDescription: String? { message }
}

private final class RecordingEvents: NSObject, SCRecordingOutputDelegate, SCStreamDelegate,
    SCStreamOutput
{
    let events: AsyncThrowingStream<RecordingEvent, any Error>
    private let continuation: AsyncThrowingStream<RecordingEvent, any Error>.Continuation
    private var receivedCompleteFrame = false

    override init() {
        (events, continuation) = AsyncThrowingStream.makeStream()
        super.init()
    }

    func recordingOutputDidStartRecording(_ recordingOutput: SCRecordingOutput) {
        continuation.yield(.started)
    }

    func recordingOutputDidFinishRecording(_ recordingOutput: SCRecordingOutput) {
        continuation.yield(.finished)
        continuation.finish()
    }

    func recordingOutput(_ recordingOutput: SCRecordingOutput, didFailWithError error: any Error) {
        continuation.finish(throwing: error)
    }

    func stream(_ stream: SCStream, didStopWithError error: any Error) {
        continuation.finish(throwing: error)
    }

    func stream(
        _ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer,
        of type: SCStreamOutputType
    ) {
        guard !receivedCompleteFrame,
            let attachments = CMSampleBufferGetSampleAttachmentsArray(
                sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
            let status = attachments.first?[.status] as? Int,
            status == SCFrameStatus.complete.rawValue
        else { return }

        receivedCompleteFrame = true
        continuation.yield(.firstFrame)
    }
}

@main
private enum ScreenRecorder {
    static func main() async {
        do {
            try await record()
        } catch {
            FileHandle.standardError.write(
                Data("ScreenCaptureKit: \(error.localizedDescription)\n".utf8))
            exit(EXIT_FAILURE)
        }
    }

    private static func record() async throws {
        guard CommandLine.arguments.count == 2 else {
            throw RecordingError(message: "Pass the recording output path.")
        }

        guard CGPreflightScreenCaptureAccess() else {
            throw RecordingError(message: "Screen recording permission has not been granted.")
        }

        report("ScreenCaptureKit permission preflight passed")
        let content = try await SCShareableContent.current
        guard let display = content.displays.first(where: { $0.displayID == CGMainDisplayID() })
        else {
            throw RecordingError(message: "The primary display is unavailable for capture.")
        }

        let filter = SCContentFilter(display: display, excludingWindows: [])
        let configuration = SCStreamConfiguration()
        configuration.width = display.width
        configuration.height = display.height
        let events = RecordingEvents()
        let stream = SCStream(filter: filter, configuration: configuration, delegate: events)
        let recordingConfiguration = SCRecordingOutputConfiguration()
        recordingConfiguration.outputURL = URL(fileURLWithPath: CommandLine.arguments[1])
        recordingConfiguration.outputFileType = .mov
        let recording = SCRecordingOutput(configuration: recordingConfiguration, delegate: events)
        try stream.addStreamOutput(
            events, type: .screen, sampleHandlerQueue: DispatchQueue(label: "screen-recording"))
        try stream.addRecordingOutput(recording)
        try await stream.startCapture()

        var iterator = events.events.makeAsyncIterator()
        var pending: Set<RecordingEvent> = [.started, .firstFrame]
        while !pending.isEmpty {
            guard let event = try await iterator.next(), pending.remove(event) != nil else {
                throw RecordingError(message: "Recording stopped before the first captured frame.")
            }
        }

        report("ScreenCaptureKit recording ready")
        await withCheckedContinuation { continuation in
            DispatchQueue.global().async {
                _ = FileHandle.standardInput.readDataToEndOfFile()
                continuation.resume()
            }
        }

        try await stream.stopCapture()
        guard try await iterator.next() == .finished else {
            throw RecordingError(message: "Recording did not finish writing the movie.")
        }

        report("ScreenCaptureKit recording finalized")
    }

    private static func report(_ message: String) {
        FileHandle.standardOutput.write(Data((message + "\n").utf8))
    }
}
