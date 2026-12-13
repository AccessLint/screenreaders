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

The setup skill installs missing tools and checks your working VM first. With voiceover-vm 0.6.1 or later, an existing managed VM can run without a template. [Grant permissions inside the VM](#grant-permissions-in-the-vm) when prompted. Once setup finishes, [test a page](#run-a-voiceover-session).

### Install Tart and the host CLI

For a first installation, run these commands in Terminal on your Mac. Add the OpenAI tap first so Homebrew can find Tart and Softnet.

```sh
brew tap openai/tools
brew install openai/tools/softnet openai/tools/tart
brew install accesslint/tap/voiceover-vm
voiceover-vm setup
```

If you already have `accesslint-voiceover-local`, run `voiceover-vm doctor`. Both `doctor` and `setup` reuse that VM and its data. You can use `voiceover-vm setup --template` to explicitly prepare a separate template for future clones.

### Grant permissions in the VM

Setup starts VoiceOver automatically. The VM’s default password is `admin`. Never enter your Mac’s password in the VM.

1. Allow **AccessLint VoiceOver Observer** to control VoiceOver when prompted.
2. In **System Settings → Privacy & Security**, grant the observer **Accessibility** access (**Device Control and Data Access**).
3. In **System Settings → Privacy & Security → Screen & System Audio Recording**, allow **AccessLint VoiceOver Observer** to record the guest screen. The preview captures no audio.
4. If **VoiceOver Utility** opens, go to **General** and enable **Allow VoiceOver to be controlled with AppleScript**.

Keep accounts and test data out of the template. Setup verifies access and shuts it down automatically. If setup times out, rerun `voiceover-vm setup`.

For a template created before live preview support, update the host CLI and run `voiceover-vm update` to upgrade the signed worker and approve Screen Recording. Existing VMs keep their own permissions. After closing any active session, `voiceover-vm reset` creates a fresh working copy and saves the previous local VM as a backup. Hosted VMs need a worker upgrade and permission in their own guest or a new clone of the updated template.

If you’re setting up manually, start and check a working copy on your Mac.

```sh
voiceover-vm doctor
```

## Run a VoiceOver session

Start a new chat. Use any HTTP or HTTPS URL the VM can reach.

> Open https://example.com/ with VoiceOver. Read the current item, move forward once, and tell me what VoiceOver says at each step. Close the session and confirm cleanup.

Keep Safari in the foreground inside the VM. After cleanup, you can test another URL or run `voiceover-vm stop`.

### Browse the web rotor

With `voiceover-vm` 0.7.0 or later on the host and `voiceover-mcp` 0.5.0 or later in the guest, the session advertises `rotor`. Try this on a page with several headings.

> Open the VoiceOver rotor, find the Headings list and move to its second item. Select it, read back the destination and confirm cleanup.

To upgrade an existing working VM, close active sessions first. Run `brew update` and `brew upgrade accesslint/tap/voiceover-vm` on the host. Inside the VM, run `brew update` and `brew upgrade accesslint/tap/voiceover-mcp`. Run `voiceover-vm doctor` on the host and reconnect your client.

### Watch a session

In an MCP Apps client, opening a local or hosted session displays the Screen Reader Lab widget. It shows the latest cursor text and speech sample. Select **Watch live** to see the Safari test window and any VoiceOver overlays in the guest. You don’t need to select a window on your Mac. Keep private information out of the guest and the test page.

The guest sends a JPEG only when the widget requests one. Frames travel in widget metadata. Select **Stop preview** to keep just the text. Capture stops when the session ends or the widget stops polling for six seconds. Watching does not extend the session.

If Screen Recording is unavailable, the widget keeps displaying the transcript and explains which permission to grant. The guest uses ScreenCaptureKit for all preview images.

### Activate a control and enter text

With VoiceOver MCP 0.3.0 or later, check that the opened session lists `act` in `capabilities`. Use a test page and synthetic data. The page can submit a form when you activate a button, and the text you enter can appear in the transcript.

> On the test form, find the Name field with VoiceOver, activate it, type “Ada” and read the field back. Leave the form unsubmitted and confirm cleanup.

VoiceOver activates the item under its cursor. Safari WebDriver types into the focused field on the main page. Text entry excludes password fields and fields inside iframes. In the local VM, you can follow links between pages and subdomains of the same site in the original tab. A link to another domain returns `blocked` and the session stays open. Hosted sessions and sessions pinned with `--test-url` still require the exact URL. See the [command examples](MAINTENANCE.md#call-the-mcp-tools-directly).

### Test a development server on your Mac

For an app running on port `3000`, run this in a separate terminal on your Mac.

```sh
voiceover-vm forward 3000
```

Leave it open and ask your agent to test `http://127.0.0.1:3000/`. Press Ctrl-C to stop forwarding.

## Use the hosted MCP

[Install the CLI](#install-tart-and-the-host-cli), run `voiceover-vm setup --template` and grant permissions, then create a separate VM for AccessLint.

```sh
voiceover-vm --from-template voiceover-hosted
```

1. In AccessLint, select a workspace, name the Mac, enter the exact test URL, and choose **Approve Mac**.
2. Wait for the terminal to confirm the connection. Keep the VM running.
3. Add `https://mcp.accesslint.com/mcp` to your client. Sign in with the same account and workspace, then test the approved URL.

See [maintenance and troubleshooting](https://github.com/AccessLint/screenreaders/blob/main/packages/voiceover-mcp/MAINTENANCE.md) for VM management and direct MCP calls.
