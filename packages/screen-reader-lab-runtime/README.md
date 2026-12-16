# Screen Reader Lab Runtime

Test Safari with VoiceOver locally or [through AccessLint](#use-the-hosted-mcp).

Each runtime ZIP includes one `./scripts/screen-reader-lab` CLI. The plugin uses `local` to manage the VM and serve MCP over stdio. The Mac app uses `hosted` to manage a dedicated VM and connect it to AccessLint. Run `./scripts/screen-reader-lab --help` to see the commands in your installation.

## Local VoiceOver testing

[Screen Reader Lab](https://github.com/AccessLint/skills/tree/main/plugins/screen-reader-lab) runs Safari and VoiceOver in a dedicated virtual machine on an Apple silicon Mac that supports a macOS 27 guest. The local runtime includes Tart, Bun, the MCP server and the `voiceover-worker` guest executable.

### Install the plugin

Install from the AccessLint marketplace on the host Mac. If you already added the marketplace, refresh it before installing.

**Codex**

```sh
codex plugin marketplace add AccessLint/skills
codex plugin add screen-reader-lab@accesslint
```

**Claude Code**

```sh
claude plugin marketplace add AccessLint/skills
claude plugin install screen-reader-lab@accesslint
```

Both plugins download the same 64 MB runtime on first launch and verify its SHA-256 before extracting it. For a standalone installation, follow the instructions included in your [desktop ZIP](https://github.com/AccessLint/skills/releases).

Choose setup after installation or ask in a new local chat.

> Set up Screen Reader Lab on this Mac and verify VoiceOver in Safari.

For manual setup, run the following commands from the plugin directory in Terminal. Use `./scripts/screen-reader-lab local --help` for the command list or `./scripts/screen-reader-lab local setup --help` for an example. Help and `--version` work offline. Creating a VM downloads a 32 GB macOS image. [Grant permissions inside the VM](#grant-permissions-in-the-vm) when prompted.

```sh
./scripts/screen-reader-lab local setup
./scripts/screen-reader-lab local doctor
```

Setup starts `accesslint-voiceover-local`, installs the matching worker, enables Safari WebDriver and checks the VoiceOver cursor. With closed stdin, setup checks permissions without requesting them.

MCP clients run `./scripts/screen-reader-lab local mcp` over stdio. Discovery lists the available tools without starting the VM.

### Grant permissions in the VM

Use the guest desktop for all approvals. The default guest username and password are both `admin`.

1. Allow **AccessLint VoiceOver Observer** to control VoiceOver. If you missed the prompt, check **System Settings → Privacy & Security → Automation**.
2. Grant the observer **Accessibility** access (**Device Control and Data Access** on macOS 27.2).
3. If **VoiceOver Utility** opens, go to **General** and enable **Allow VoiceOver to be controlled with AppleScript**.

Run `./scripts/screen-reader-lab local doctor` to diagnose an existing VM without requesting permissions.

For live preview, run `./scripts/screen-reader-lab local setup --preview` on your Mac. In the guest, allow the observer under **Privacy & Security → Screen & System Audio Recording**.

## Run a VoiceOver session

Start a new chat. Use any HTTP or HTTPS URL the VM can reach.

> Open https://example.com/ with VoiceOver. Read the current item, move forward once, and tell me what VoiceOver says at each step. Close the session and confirm cleanup.

After cleanup, you can test another URL or run `./scripts/screen-reader-lab local stop`.

### Test a development server on your Mac

For an app running on port `3000`, run this in a separate terminal on your Mac.

```sh
./scripts/screen-reader-lab local forward 3000
```

Leave it open and ask your agent to test `http://127.0.0.1:3000/`. Press Ctrl-C to stop forwarding.

## Use the hosted MCP

For manual setup, use `screen-reader-lab-hosted-runtime-darwin-arm64.zip` from the [Screen Reader Lab Runtime workflow](https://github.com/AccessLint/screen-reader-lab/actions/workflows/screen-reader-lab-runtime.yml). Verify the archive against its SHA-256 file and extract it to a permanent folder. In that folder on your Mac, run these commands one at a time.

```sh
./scripts/screen-reader-lab hosted setup
./scripts/screen-reader-lab hosted connect
```

Approve the permissions in `accesslint-voiceover-hosted`, including Screen Recording for live preview. Run `connect` in Terminal and keep the pairing code private. Enter it in AccessLint under **Settings → Connect a Mac** and approve your test websites. Add `https://mcp.accesslint.com/mcp` to the client. See `./scripts/screen-reader-lab hosted --help` and the [hosted setup guide](deploy/desktop/hosted-readme.md) for service controls and diagnostics.

## Build from the workspace

Run `bun run build:runtime` from the repository root, then use `packages/screen-reader-lab-runtime/lib/cli.js --help` for the development worker. Run `bun run format` separately to format sources.

On an Apple silicon Mac, `bun run package:desktop` builds the local ZIP and writes its SHA-256 alongside it in `tmp/desktop`. Add `--hosted` for the hosted ZIP. Use `--observer PATH` to supply a signed observer app and an optional final directory to choose where to write the ZIP.

`bun run release:desktop` produces release artifacts in `tmp/desktop-release`. It signs and notarizes the observer or validates the notarization of a supplied app. Use `--help` to inspect either task without starting a build.

## Publish a hosted runtime for the Mac app

Run [Publish hosted Screen Reader Lab runtime](https://github.com/AccessLint/screen-reader-lab/actions/workflows/publish-hosted-runtime.yml) on `main` and approve the observer signing job. A successful run publishes the hosted ZIP and checksum under `screen-reader-lab-runtime-<commit>`. The release leaves GitHub’s latest release selection unchanged.

Copy the JSON from the job summary into `runtime.lock.json` at the root of [the Mac app repository](https://github.com/AccessLint/screen-reader-lab-mac). Review that change before tagging an app release. The regular runtime workflow still produces CI artifacts only.

## Dependency updates

[Renovate](../../.github/renovate.json) checks weekly. Routine workspace and Actions updates can merge after VoiceOver CI passes and GitHub verifies the bot commits. Major upgrades and bundled tools require review.

Review the version and archive checksum together in [runtime-dependencies.json](deploy/runtime-dependencies.json). Bun must match the root `packageManager` version. The packager verifies upstream archives before extraction and checks the signing identities of Bun and cloudflared. Review any change to their license files before updating a license checksum.

Update the macOS image digest and its three size fields together after testing the new image. Check download progress when upgrading Tart.
