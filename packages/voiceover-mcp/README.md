# VoiceOver MCP

Navigate Safari with VoiceOver and read its announcements from Codex, Claude Code, or the [AccessLint connector](#use-the-hosted-mcp). Use an Apple silicon Mac that can run a macOS 27 Tart VM, or [enroll a dedicated Mac](#enroll-an-existing-mac-directly).

## Use a local Tart VM from Codex or Claude Code

Local sessions need no AccessLint account. Install the Homebrew CLI and prepare a reusable VM template. If you already have 0.1.0, run `brew update` and `brew upgrade accesslint/tap/voiceover-vm` before setup.

```sh
brew install accesslint/tap/voiceover-vm
voiceover-vm setup
```

### Grant permissions in the VM

1. In the VM, turn on VoiceOver. In **VoiceOver Utility → General**, enable **Allow VoiceOver to be controlled with AppleScript**.
2. Grant **AccessLint VoiceOver Observer** Automation access to VoiceOver and Accessibility access (**Device Control and Data Access** on macOS 27.2). Press Return in the host terminal when prompted.

Setup stops the template when permissions are ready. Keep it free of sign-ins, credentials, and test data.

### Choose a page and install the plugin

Choose one exact URL that Safari can reach from inside the VM. Replace the example below with your page. In the VM, `localhost` refers to the VM itself.

```sh
voiceover-vm configure 'https://example.com/'
voiceover-vm doctor
```

`doctor` starts a working copy and checks the URL and permissions. Install **VoiceOver in Tart** for your client, then start a new chat.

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

The [plugin](https://github.com/AccessLint/skills/tree/main/plugins/voiceover-tart) runs `voiceover-vm mcp` automatically. To change pages, run `voiceover-vm configure URL` and reconnect the plugin.

## Run a VoiceOver session

Give your agent the exact URL you configured.

> Open https://example.com/ with VoiceOver. Read the current item, move forward once, and report what VoiceOver says at each step. Close the session and confirm cleanup.

Keep the Safari test window in the foreground. Sessions end after 45 seconds without a command or five minutes total. After cleanup, run `voiceover-vm stop` to shut down the local VM. [MCP tool calls and cleanup receipts](MAINTENANCE.md#call-the-mcp-tools-directly)

## Use the hosted MCP

Hosted sessions require **Settings → Connect a Mac** in AccessLint. On the host Mac, create a separate VM.

```sh
brew install accesslint/tap/voiceover-vm
voiceover-vm accesslint-voiceover
```

1. Follow the browser approval link. Choose a workspace, name the Mac, enter the exact test URL, and select **Approve Mac**.
2. In the VM, [enable VoiceOver and grant observer permissions](#grant-permissions-in-the-vm). Wait for the terminal to report that VoiceOver MCP is reachable.
3. Keep the VM running. Add `https://mcp.accesslint.com/mcp` to your MCP client, sign in with the same user and workspace, and [try a session](#run-a-voiceover-session).

## Enroll an existing Mac directly

On a dedicated Apple silicon Mac running macOS 27 or later, log in as the desktop user. Enable VoiceOver and AppleScript control, then run the following commands and follow the approval prompts.

```sh
/usr/bin/safaridriver --enable
brew install accesslint/tap/voiceover-mcp
voiceover-mcp enroll
brew services start voiceover-mcp --file="$(brew --prefix)/etc/voiceover-mcp/homebrew.mxcl.voiceover-mcp.plist"
voiceover-mcp wait
```

Connect your MCP client as in [hosted setup](#use-the-hosted-mcp).

See [maintenance](MAINTENANCE.md) for manual configuration, VM management, troubleshooting, and releases.
