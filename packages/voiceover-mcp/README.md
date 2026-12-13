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

Setup downloads a pinned macOS image on first use and starts `accesslint-voiceover-local`. It installs or updates the worker in that VM, enables Safari WebDriver, starts VoiceOver and checks the worker connection and cursor. The VM stays running. Rerun setup to resume after an interruption or update the worker in place.

### Grant permissions in the VM

Use the guest desktop for all approvals. The default guest username and password are both `admin`. Never enter your Mac’s password in the VM.

1. Allow **AccessLint VoiceOver Observer** to control VoiceOver. If you missed the prompt, check **System Settings → Privacy & Security → Automation**.
2. Grant the observer **Accessibility** access (**Device Control and Data Access** on macOS 27.2).
3. If **VoiceOver Utility** opens, go to **General** and enable **Allow VoiceOver to be controlled with AppleScript**.

Setup waits up to five minutes for approvals. Run `voiceover-vm doctor` to diagnose an existing VM without requesting permissions. Neither command opens a test page.

**Live preview is optional.** For [Watch live](#watch-a-session), run `voiceover-vm setup --preview` on your Mac. In the guest, allow the observer under **Privacy & Security → Screen & System Audio Recording**. The preview captures no audio. You can continue reading and navigating without this permission.

## Run a VoiceOver session

Start a new chat. Use any HTTP or HTTPS URL the VM can reach.

> Open https://example.com/ with VoiceOver. Read the current item, move forward once, and tell me what VoiceOver says at each step. Close the session and confirm cleanup.

Keep Safari in the foreground inside the VM. After cleanup, you can test another URL or run `voiceover-vm stop`.

### Browse the web rotor

When the session advertises `rotor`, try this on a page with several headings.

> Open the VoiceOver rotor, find the Headings list and move to its second item. Select it, read back the destination and confirm cleanup.

### Watch a session

In an MCP Apps client, opening a local or hosted session displays the Screen Reader Lab widget. It shows the latest cursor text and speech sample. Select **Watch live** to see the Safari test window and any VoiceOver overlays in the guest. You don’t need to select a window on your Mac. Keep private information out of the guest and the test page.

The guest sends a JPEG only when the widget requests one. Frames travel in widget metadata. Select **Stop preview** to keep just the text. Capture stops when the session ends or the widget stops polling for six seconds. Watching does not extend the session.

If Screen Recording is unavailable, the widget keeps displaying the transcript and explains which permission to grant. The guest uses ScreenCaptureKit for all preview images.

### Activate a control and enter text

Check that the opened session lists `act` in `capabilities`. Use a test page and synthetic data. The page can submit a form when you activate a button, and the text you enter can appear in the transcript.

> On the test form, find the Name field with VoiceOver, activate it, type “Ada” and read the field back. Leave the form unsubmitted and confirm cleanup.

VoiceOver activates the item under its cursor. Safari WebDriver types into the focused field on the main page. Text entry excludes password fields and fields inside iframes. In the local VM, you can follow links between pages and subdomains of the same site in the original tab. A link to another domain returns `blocked` and the session stays open. Hosted sessions follow the websites approved for the selected Mac. Sessions pinned with `--test-url` stay on that page. See the [command examples](MAINTENANCE.md#call-the-mcp-tools-directly).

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

Enable Safari WebDriver and grant the observer Automation and Accessibility when prompted. If VoiceOver Utility opens, enable AppleScript control. Open the AccessLint link on a trusted device and enter the eight-character code shown in the terminal within ten minutes. Choose the workspace, name this Mac and enter approved websites. If interrupted, rerun setup to resume enrollment.

By default the worker runs in this terminal. Stop it with Control-C and restart it with `voiceover-mcp serve`. Add `--preview` to setup to request Screen Recording for live previews. Use `--service` to run through Homebrew at login and check tunnel reachability. Both options can be combined. The Mac needs an active desktop session even when running as a service.

### Choose a Mac and approved websites

Add `https://mcp.accesslint.com/mcp` to the client. Sign in to the same workspace. Ask it to list your Macs and open a URL on one by name. Use **Connect a Mac** in Settings to set a default per workspace or switch back to automatic selection. An explicit selection overrides the default. If a selected Mac is busy, offline or does not allow the URL, the session will not move to a different Mac.

Enter one rule per line. You can combine up to 50 URLs, domains and subdomain wildcards.

| Rule | What it allows |
| --- | --- |
| `http://localhost:3000/fixture` | Only that URL, including its port and path |
| `example.com` | All HTTPS pages on that host at the default port |
| `*.example.com` | HTTPS subdomains at any depth at the default port, excluding `example.com` |
| `*` on its own | Any HTTP or HTTPS site reachable from the Mac, including local and private network services |

To cover a root domain and its subdomains, enter both rules. Domains can be used together for flows across sites. A page approved solely by a literal URL stays pinned to that page. URLs containing credentials are rejected. To change sites, close any active session, save the settings and wait for the next worker check-in.

Use unrestricted access only on an isolated test Mac with appropriate network restrictions. Safari can contact a redirect destination before the worker detects it. The website rules do not filter all network traffic.

See [maintenance and troubleshooting](MAINTENANCE.md) for VM management and direct MCP calls.
