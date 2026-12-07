# VoiceOver Companion MCP

VoiceOver Companion provides MCP tools over standard input and output. Sessions require the app running on a logged-in Apple silicon Mac with macOS 27 or later and Xcode 27 or later. The app includes Node.js for its bundled MCP launcher. URL targets also require Safari WebDriver. [SDK requirements](../voiceover/README.md#requirements)

## Connect to VoiceOver Companion

In the app, choose **Settings… → Copy Codex Setup** and run the copied command on the test Mac. For another stdio MCP client, use the app's `Contents/MacOS/voiceover-mcp` executable as the server command.

When the client first opens a session, choose **Allow MCP Access** in the menu bar. [Bundled MCP setup](../voiceover/README.md#connect-the-bundled-mcp-server)

### Connect to a dedicated macOS VM over SSH

Install the companion at `/Applications/VoiceOver Companion.app` and open it in the guest's logged-in desktop session. Configure an SSH host alias for that desktop user and verify the guest's SSH host key during provisioning. Use a dedicated VM whose desktop account you trust. This handshake controls MCP access. The guest still needs Xcode, a logged-in desktop, and any macOS permissions required by the test.

On the initiating host, use Node.js 22 or later to generate a separate MCP key for each VM:

```sh
node <<'NODE'
const { generateKeyPairSync } = require('node:crypto');
const { writeFileSync } = require('node:fs');
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
writeFileSync('voiceover-vm.pem', privateKey.export({ type: 'pkcs8', format: 'pem' }), {
  mode: 0o600,
  flag: 'wx',
});
writeFileSync('voiceover-vm.pub', publicKey.export({ type: 'spki', format: 'pem' }), {
  flag: 'wx',
});
NODE
scp voiceover-vm.pub voiceover-vm:voiceover-vm.pub
```

Keep the private PEM on the host. From an administrator session in the guest, install the public PEM into the system enrollment path:

```sh
sudo install -o root -g wheel -m 0644 voiceover-vm.pub /private/etc/accesslint-voiceover-mcp.pub.new
sudo mv /private/etc/accesslint-voiceover-mcp.pub.new /private/etc/accesslint-voiceover-mcp.pub
```

Use `voiceover-mcp-ssh.cjs` from the companion's `Contents/Resources` or from this package's `lib` after a build. Configure the following as your MCP stdio command, using absolute paths:

```sh
node /path/to/voiceover-mcp-ssh.cjs voiceover-vm /path/to/voiceover-vm.pem
```

Append the path to an SSH config file if you use a separate one. Each connection proves possession of the enrolled key before starting MCP and receives a grant for up to 30 minutes. SSH connects the host to the bundled MCP. Inside the guest, the MCP exchanges the challenge and proof with the companion over a private Unix socket. Reconnect the client to obtain a new grant.

**Revoke All Access** in the app ends current grants. To prevent the key from reconnecting, remove `/private/etc/accesslint-voiceover-mcp.pub` in the guest as an administrator. Removal or replacement also ends active grants for the old key. The fingerprint is the SHA-256 digest of the public key's DER bytes. For the enrolled PEM, run:

```sh
sed '/^-----/d' /private/etc/accesslint-voiceover-mcp.pub | base64 -D | shasum -a 256
```

### Serve shared VoiceOver sessions over HTTPS

Run the gateway on a host that can reach the configured macOS guests over SSH. Use dedicated, logged-in test desktops with the signed companion running and a separate enrolled key for each guest. The gateway exposes Safari navigation and speech for specific test URLs. It allocates one session at a time per guest and authorizes session operations using the caller's OAuth subject and client ID.

Build the engine and both executables from the repository root.

```sh
bun run build:voiceover-engine
bun run --filter @accesslint/voiceover-mcp build
bun run --filter @accesslint/voiceover-mcp build:http
```

Pass an absolute path to a JSON configuration file:

```json
{
  "resource": "https://voiceover.example.test:8443/mcp",
  "listenHost": "127.0.0.1",
  "listenPort": 8443,
  "tls": {
    "certFile": "/path/to/tls-chain.pem",
    "keyFile": "/path/to/tls-key.pem"
  },
  "oauth": {
    "issuer": "https://identity.example.test",
    "jwksUrl": "https://identity.example.test/jwks"
  },
  "testUrls": ["https://fixtures.example.test/checkout"],
  "stateDirectory": "/path/to/private/gateway-state",
  "guests": [{
    "id": "tart-pilot",
    "sshHost": "voiceover-vm",
    "keyFile": "/path/to/voiceover-vm.pem",
    "sshConfig": "/path/to/ssh-config"
  }]
}
```

```sh
node packages/voiceover-mcp/lib/voiceover-mcp-http.mjs /path/to/gateway.json
```

The test URL is interpreted inside the guest. Use trusted fixtures and apply browser egress policy on the guest network where needed. Register the exact HTTPS `resource` URL as the OAuth audience and issue [JWT access tokens](https://www.rfc-editor.org/rfc/rfc9068) with the `voiceover:run` scope. The gateway advertises protected-resource metadata at `/.well-known/oauth-protected-resource/mcp`. HTTPS, issuer, signature, audience, expiry, and scope are checked for each MCP request. Set `allowedOrigins` to the explicit HTTPS browser origins when browser-based clients need access.

Run one gateway process with a persistent state directory. A session closes when its owner closes it, after 45 seconds without a navigation command, or after five minutes. When cleanup cannot be verified or the gateway crashes mid-session, the guest's `<id>.lease` marker survives. Verify desktop recovery and close any leftover test session before removing the marker and assigning the guest again.

## Run a VoiceOver session

Start your test site locally, then ask either client to run a check. Replace the URL with your test page.

> Use the VoiceOver MCP to open http://localhost:3000/checkout, read the current item, move forward once, and tell me what VoiceOver says. Close the session and confirm cleanup when you’re done.

1. Call `voiceover_session_open` with an authorized test `url` to open a dedicated Safari window, or with an `applicationId` such as `com.apple.TextEdit` to attach to that app’s existing foreground window. The companion starts VoiceOver if needed.
2. Pass the returned `sessionId` and a fresh `commandId` to `voiceover_session_command`. Use `{"kind":"read"}` for current-item speech or `{"kind":"move","direction":"forward"}` to move the VoiceOver cursor. Use `{"kind":"observe"}` to get the last phrase and both cursor texts.
3. Use `{"kind":"act","action":"vo-rotor"}` to open the rotor. Send rotor navigation and selection as separate actions, such as `right`, `down`, `return`, or `escape`. The companion checks the window before and after the action. Its AppleScript helper also checks the bundle ID, PID, and exact window title before sending input.
4. Call `voiceover_session_close` when finished. If it reports `closing`, use `voiceover_session_status` until it reports the cleanup receipt. Look up a lost command reply with the session and command IDs before deciding whether to send another action.

Keep the test window foreground throughout the session. The companion begins cleanup if the window loses focus, closes browser windows it opened, and restores VoiceOver to its initial state.

Safari WebDriver can intercept desktop input sent to its automation windows. For a test that needs keyboard input delivered to Safari itself, open the test page in a regular Safari window and target `applicationId: "com.apple.Safari"`. [Safari WebDriver input isolation](https://developer.apple.com/documentation/safari-developer-tools/webdriver/#Glass-Panes)

## Permissions

Native reads and moves use XCTest. The companion’s AppleScript actions and observations require macOS Accessibility and Automation grants. Call `voiceover_status` with `checkPermissions: true` for a read-only check. If macOS permits Automation but phrase or cursor sampling fails, check **VoiceOver Utility → General → Allow VoiceOver to be controlled with AppleScript**. [macOS Accessibility access](https://support.apple.com/guide/mac-help/mh43185/mac) · [Automation access](https://support.apple.com/guide/mac-help/mchl108e1718/mac) · [VoiceOver scripting settings](https://support.apple.com/guide/voiceover/cpvougen/mac)

## Develop and build

Run from the repository root with the repository’s version of Bun.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run test:voiceover
bun run --filter @accesslint/voiceover-mcp check
bash packages/voiceover-engine/companion/build.sh
```

With the app closed, set `ACCESSLINT_VOICEOVER_TEST_EXECUTABLE` to its `Contents/MacOS/voiceover-mcp` path to run the stdio smoke test through the launcher.
