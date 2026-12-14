# VoiceOver MCP

Test Safari with VoiceOver locally or [through AccessLint](#use-the-hosted-mcp).

## Local VoiceOver testing

[Screen Reader Lab](https://github.com/AccessLint/skills/tree/main/plugins/screen-reader-lab) sets up a local Tart VM and connects to it over stdio. You need Homebrew and an Apple silicon Mac that supports a macOS 27 guest.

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

Choose setup after installation or ask in a new local chat.

> Set up Screen Reader Lab on this Mac and verify VoiceOver in Safari.

The setup skill installs missing tools and runs `voiceover-vm setup`. [Grant permissions inside the VM](#grant-permissions-in-the-vm) when prompted. Once setup finishes, [test a page](#run-a-voiceover-session).

### Install Tart and the host CLI

For a first installation, run these commands in Terminal on your Mac. Add the OpenAI tap first so Homebrew can find Tart and Softnet.

```sh
brew tap openai/tools
brew install openai/tools/softnet openai/tools/tart
brew install accesslint/tap/voiceover-vm
voiceover-vm setup
```

Setup downloads a pinned macOS image on first use and starts `accesslint-voiceover-local`. It installs or updates the worker in that VM, enables Safari WebDriver, starts VoiceOver and checks the worker connection and cursor.

### Grant permissions in the VM

Use the guest desktop for all approvals. The default guest username and password are both `admin`.

1. Allow **AccessLint VoiceOver Observer** to control VoiceOver. If you missed the prompt, check **System Settings → Privacy & Security → Automation**.
2. Grant the observer **Accessibility** access (**Device Control and Data Access** on macOS 27.2).
3. If **VoiceOver Utility** opens, go to **General** and enable **Allow VoiceOver to be controlled with AppleScript**.

Run `voiceover-vm doctor` to diagnose an existing VM without requesting permissions.

For [Watch live](#watch-a-session), run `voiceover-vm setup --preview` on your Mac. In the guest, allow the observer under **Privacy & Security → Screen & System Audio Recording**.

## Run a VoiceOver session

Start a new chat. Use any HTTP or HTTPS URL the VM can reach.

> Open https://example.com/ with VoiceOver. Read the current item, move forward once, and tell me what VoiceOver says at each step. Close the session and confirm cleanup.

After cleanup, you can test another URL or run `voiceover-vm stop`.

### Test a development server on your Mac

For an app running on port `3000`, run this in a separate terminal on your Mac.

```sh
voiceover-vm forward 3000
```

Leave it open and ask your agent to test `http://127.0.0.1:3000/`. Press Ctrl-C to stop forwarding.

## Use the hosted MCP

### Pair a dedicated Mac or macOS VM

Keep `accesslint-voiceover-local` dedicated to local testing. For hosted sessions, sign in to a separate Apple silicon Mac or macOS VM and turn on VoiceOver. Run these commands **inside that desktop**.

```sh
brew install accesslint/tap/voiceover-mcp
voiceover-mcp setup
```

### Choose a Mac and approved websites

Add `https://mcp.accesslint.com/mcp` to the client.
