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
    fail("Could not locate VoiceOver Companion.")
}

let bundleURL = URL(fileURLWithPath: String(cString: executable)).resolvingSymlinksInPath()
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
guard let bundle = Bundle(url: bundleURL),
    let node = bundle.url(forAuxiliaryExecutable: "node"),
    FileManager.default.isExecutableFile(atPath: node.path),
    let resources = bundle.resourceURL
else {
    fail("Bundled Node.js is missing. Reinstall VoiceOver Companion.")
}

let server = resources.appending(path: "voiceover-mcp.cjs")
guard FileManager.default.isReadableFile(atPath: server.path) else {
    fail("VoiceOver Companion is missing its bundled MCP server.")
}

let options = Array(CommandLine.arguments.dropFirst())
guard options.isEmpty || options == ["--vm-pair"] else {
    fail("Usage: voiceover-mcp [--vm-pair]")
}

var arguments = ([node.path, server.path, bundleURL.path] + options).map { strdup($0) } + [nil]
execv(node.path, &arguments)
fail("VoiceOver Companion could not launch its MCP server.")
