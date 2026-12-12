# VoiceOver MCP

Test Safari with VoiceOver locally or [through AccessLint](#use-the-hosted-mcp). Local tests need no account.

## Use a local Tart VM from Codex or Claude Code

On an Apple silicon Mac with Homebrew, run these commands in Terminal to install the latest tools and create a reusable macOS template.

```sh
brew install openai/tools/softnet openai/tools/tart accesslint/tap/voiceover-vm
voiceover-vm setup
```

### Grant permissions in the VM

Setup starts VoiceOver automatically. The VM’s default password is `admin`. Never enter your Mac’s password in the VM.

1. Allow **AccessLint VoiceOver Observer** to control VoiceOver when prompted.
2. In **System Settings → Privacy & Security**, grant the observer **Accessibility** access (**Device Control and Data Access**).
3. If **VoiceOver Utility** opens, go to **General** and enable **Allow VoiceOver to be controlled with AppleScript**.

Keep accounts and test data out of the template. Setup verifies access and shuts it down automatically. If setup times out, rerun `voiceover-vm setup`.

Back on your Mac, start and check a working copy.

```sh
voiceover-vm doctor
```

### Install the plugin

Run the commands for your client on your Mac.

**Codex**

```sh
codex plugin marketplace add AccessLint/skills
codex plugin add voiceover-tart@accesslint
```

**Claude Code**

```sh
claude plugin marketplace add AccessLint/skills
claude plugin install voiceover-tart@accesslint
```

## Run a VoiceOver session

Start a new chat. Use any HTTP or HTTPS URL the VM can reach.

> Open https://example.com/ with VoiceOver. Read the current item, move forward once, and tell me what VoiceOver says at each step. Close the session and confirm cleanup.

Keep Safari in the foreground inside the VM. After cleanup, you can test another URL or run `voiceover-vm stop`.

### Test a development server on your Mac

For an app running on port `3000`, run this in a separate terminal on your Mac.

```sh
voiceover-vm forward 3000
```

Leave it open and ask your agent to test `http://127.0.0.1:3000/`. Press Ctrl-C to stop forwarding.

## Use the hosted MCP

[Set up the template](#use-a-local-tart-vm-from-codex-or-claude-code) and grant permissions, then create a separate VM for AccessLint.

```sh
voiceover-vm --from-template voiceover-hosted
```

1. In AccessLint, select a workspace, name the Mac, enter the exact test URL, and choose **Approve Mac**.
2. Wait for the terminal to confirm the connection. Keep the VM running.
3. Add `https://mcp.accesslint.com/mcp` to your client. Sign in with the same account and workspace, then test the approved URL.

See [maintenance and troubleshooting](https://github.com/AccessLint/screenreaders/blob/main/packages/voiceover-mcp/MAINTENANCE.md) for VM management and direct MCP calls.
