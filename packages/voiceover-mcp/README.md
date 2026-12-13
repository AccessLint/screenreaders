# VoiceOver MCP

Test Safari with VoiceOver locally or [through AccessLint](#use-the-hosted-mcp). Local tests need no account.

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

If `voiceover-vm doctor` already passed, [test a page](#run-a-voiceover-session). Otherwise, choose setup after installation or ask in a new local chat.

> Set up Screen Reader Lab on this Mac and verify VoiceOver in Safari.

The setup skill installs missing tools, prepares the template and checks the working VM. [Grant permissions inside the VM](#grant-permissions-in-the-vm) when prompted. Once setup finishes, [test a page](#run-a-voiceover-session).

### Install Tart and the host CLI

For manual setup, run these commands in Terminal on your Mac to create a reusable macOS template. Add the OpenAI tap first so Homebrew can find Tart and Softnet.

```sh
brew tap openai/tools
brew install openai/tools/softnet openai/tools/tart
brew install accesslint/tap/voiceover-vm
voiceover-vm setup
```

### Grant permissions in the VM

Setup starts VoiceOver automatically. The VM’s default password is `admin`. Never enter your Mac’s password in the VM.

1. Allow **AccessLint VoiceOver Observer** to control VoiceOver when prompted.
2. In **System Settings → Privacy & Security**, grant the observer **Accessibility** access (**Device Control and Data Access**).
3. If **VoiceOver Utility** opens, go to **General** and enable **Allow VoiceOver to be controlled with AppleScript**.

Keep accounts and test data out of the template. Setup verifies access and shuts it down automatically. If setup times out, rerun `voiceover-vm setup`.

If you’re setting up manually, start and check a working copy on your Mac.

```sh
voiceover-vm doctor
```

## Run a VoiceOver session

Start a new chat. Use any HTTP or HTTPS URL the VM can reach.

> Open https://example.com/ with VoiceOver. Read the current item, move forward once, and tell me what VoiceOver says at each step. Close the session and confirm cleanup.

Keep Safari in the foreground inside the VM. After cleanup, you can test another URL or run `voiceover-vm stop`.

### Activate a control and enter text

With VoiceOver MCP 0.3.0 or later, check that the opened session lists `act` in `capabilities`. Use a test page and synthetic data. The page can submit a form when you activate a button, and the text you enter can appear in the transcript.

> On the test form, find the Name field with VoiceOver, activate it, type “Ada” and read the field back. Leave the form unsubmitted and confirm cleanup.

VoiceOver activates the item under its cursor. Safari WebDriver types into the focused field on the main page. Text entry excludes password fields and fields inside iframes. The worker checks that the original page remains open and ends the session if the URL changes. See the [command examples](MAINTENANCE.md#call-the-mcp-tools-directly).

### Test a development server on your Mac

For an app running on port `3000`, run this in a separate terminal on your Mac.

```sh
voiceover-vm forward 3000
```

Leave it open and ask your agent to test `http://127.0.0.1:3000/`. Press Ctrl-C to stop forwarding.

## Use the hosted MCP

[Set up the template](#install-tart-and-the-host-cli) and grant permissions, then create a separate VM for AccessLint.

```sh
voiceover-vm --from-template voiceover-hosted
```

1. In AccessLint, select a workspace, name the Mac, enter the exact test URL, and choose **Approve Mac**.
2. Wait for the terminal to confirm the connection. Keep the VM running.
3. Add `https://mcp.accesslint.com/mcp` to your client. Sign in with the same account and workspace, then test the approved URL.

See [maintenance and troubleshooting](https://github.com/AccessLint/screenreaders/blob/main/packages/voiceover-mcp/MAINTENANCE.md) for VM management and direct MCP calls.
