import Darwin
import Foundation

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data("\(message)\n".utf8))
    exit(1)
}

var capacity: UInt32 = 0
_ = _NSGetExecutablePath(nil, &capacity)
var executable = [CChar](repeating: 0, count: Int(capacity))
guard _NSGetExecutablePath(&executable, &capacity) == 0 else {
    fail("Could not locate the AccessLint VoiceOver app.")
}

let bundleURL = URL(fileURLWithPath: String(cString: executable)).resolvingSymlinksInPath()
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
guard let bundle = Bundle(url: bundleURL),
    let node = bundle.object(forInfoDictionaryKey: "AccessLintNode") as? String,
    FileManager.default.isExecutableFile(atPath: node),
    let resources = bundle.resourceURL
else {
    fail("The AccessLint VoiceOver app could not find its configured Node runtime.")
}

let server = resources.appending(
    path: "node_modules/@accesslint/voiceover-mcp/lib/voiceover-mcp.cjs")
guard FileManager.default.isReadableFile(atPath: server.path) else {
    fail("The AccessLint VoiceOver app is missing its bundled MCP server.")
}

var arguments = [node, server.path, "--companion", bundleURL.path].map { strdup($0) } + [nil]
execv(node, &arguments)
fail("Could not launch the AccessLint VoiceOver MCP server.")
