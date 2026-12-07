# VoiceOver Companion engine

The companion owns the macOS desktop session, XCTest runner, AppleScript actions, and cleanup. The [TypeScript SDK](../voiceover/README.md) and local MCP use its Unix socket. The hosted worker calls the same session owner inside the app. The engine and its companion client protocol are private workspaces bundled with the app.

Build the app from the repository root with Bun 1.4.5 and Xcode 27 or later.

```sh
bun install --frozen-lockfile --ignore-scripts
bash packages/voiceover-engine/companion/build.sh
```

## Desktop lock diagnostics

From the same Mac and user account that ran the test, set `app` to the location of `VoiceOver Companion.app` and inspect the lock.

```sh
diagnostics="$app/Contents/Resources/node_modules/@accesslint/voiceover-engine/lib/diagnostics.js"
"$app/Contents/MacOS/node" "$diagnostics" status
```

After an interrupted run, pass the reported run ID to `recover`.

```sh
"$app/Contents/MacOS/node" "$diagnostics" recover RUN_ID
```

Recovery checks the previous processes and the cleanup record before archiving the lock. If VoiceOver is still in a different enabled state, restore its original state and retry. A lock with missing ownership or launch evidence stays in place. Resolve any lock from the retired WebKit runner with the version that created it before upgrading.

### XCTest runner and protocol

Xcode builds and ad-hoc signs the XCTest runner on the first run for a given set of native sources, Xcode installation, toolchain, SDK, and destination. The companion caches the runner and `.xctestrun` under `~/Library/Caches/com.accesslint.voiceover/xcode` and uses `xcodebuild test-without-building` on later runs. It rebuilds if the cache entry is incomplete or the inputs change. Each run has separate control files, logs, and any Xcode result bundle it produces.

- `src/safari-target.ts` owns the WebDriver session. It temporarily marks the page title so XCTest can match the native window, then restores the title before VoiceOver starts.
- `src/runner-socket.ts` and `native/RunnerSocket.swift` handle the WebSocket transport. The companion opens an ephemeral IPv4 loopback port and gives the signed runner the endpoint and a one-time upgrade credential through a versioned `session.json`. The companion alone writes session files. It records launch intent and cleanup evidence in the desktop lock before acknowledging ownership changes. An advisory guard serializes lock acquisition, release, and recovery.
- `src/runner-protocol.ts` defines the Zod validators and generates the [wire schema](schema/runner.schema.json). Use `#/$defs/hostToRunner` or `#/$defs/runnerToHost` for socket messages and `#/$defs/bootstrap` for startup data. Swift uses Foundation codecs. Contract tests check both implementations against shared startup, ownership, command, and reply fixtures.

After changing the protocol, use JSON Schema-compatible constraints and run `bun run --filter @accesslint/voiceover-engine schema:generate` to regenerate the schema.
    bun run test:voiceover
