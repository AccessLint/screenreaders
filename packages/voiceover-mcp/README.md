# VoiceOver MCP

Use Codex or Claude Code to navigate Safari and read what VoiceOver announces. Run locally on an Apple silicon Mac that supports a macOS 27 Tart VM, or [connect through AccessLint](#use-the-hosted-mcp).

## Use a local Tart VM from Codex or Claude Code

Start with Homebrew and your preferred client. Run the commands on your host Mac. Local sessions use stdio and need no AccessLint account, tunnel, or Xcode installation.

### Install Tart and the host CLI

```sh
brew install openai/tools/softnet openai/tools/tart accesslint/tap/voiceover-vm
```

If you have `voiceover-vm` 0.4.0 or earlier, run `brew update` and `brew upgrade accesslint/tap/voiceover-vm` before setup. Older versions may ask you to start VoiceOver manually and press Return.

Run setup in an interactive terminal on your Mac to create a reusable macOS template. Host CLI 0.5.0 or later installs the signed worker and prebuilt observer, enables Safari WebDriver, and starts VoiceOver in the VM.

```sh
voiceover-vm setup
```

Keep the template free of sign-ins, credentials, and test data. Every clone copies the guest account.

### Grant permissions in the VM

During `voiceover-vm setup`, you have up to five minutes to grant any missing permissions inside `accesslint-voiceover-template`.

**If the VM asks for a password**, enter `admin` unless you changed the VM password. The [default username](https://tart.run/quick-start/#ssh-access) is also `admin`. Never enter your Mac’s login password in the VM.

1. Allow **AccessLint VoiceOver Observer** to control VoiceOver when macOS asks. If you denied the prompt, enable VoiceOver for the observer under **System Settings → Privacy & Security → Automation**.
2. In **System Settings → Privacy & Security**, grant the observer **Accessibility** access (**Device Control and Data Access** on macOS 27.2).
3. If setup opens **VoiceOver Utility**, select **General** and enable **Allow VoiceOver to be controlled with AppleScript**.

Setup rechecks automatically. Once the observer can read the VoiceOver cursor, setup shuts down the template and marks it ready. The cursor text stays inside the VM.

If setup times out, rerun `voiceover-vm setup` in an interactive terminal on your Mac to resume the same template. Noninteractive runs check existing permissions without requesting new ones.

Setup skips a prepared template while it's stopped. Use [`voiceover-vm update`](MAINTENANCE.md#manage-a-local-vm) to update the worker and repeat the checks.

### Check the working VM

Check the host CLI version with `brew list --versions voiceover-vm`.

- **0.2.0** requires a page before the first check. Run `voiceover-vm configure 'https://example.com/'` on the host. To change pages later, repeat the command with the new URL and reconnect your client.
- **0.3.0 or later** lets you choose a page in each session. Skip `configure`. This requires guest worker 0.2.0 or later. If you upgraded an existing template, [update the worker and refresh the clone](MAINTENANCE.md#manage-a-local-vm).

```sh
voiceover-vm doctor
```

The first check starts a working clone of the approved template. It verifies the worker and observer permissions without opening Safari. If macOS prompts again, grant access in the clone and rerun `voiceover-vm doctor`.

### Install the plugin

Choose your client, then start a new chat.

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

The [VoiceOver in Tart plugin](https://github.com/AccessLint/skills/tree/main/plugins/voiceover-tart) runs `voiceover-vm mcp` to start or reuse the working VM. If you prefer a direct Codex connection, skip the plugin and run `codex mcp add voiceover -- "$(command -v voiceover-vm)" mcp`.

## Run a VoiceOver session

Choose an HTTP or HTTPS page that Safari can reach from inside the VM. Keep credentials out of URLs. For a [development server on your Mac](#test-a-development-server-on-your-mac), forward its port to the local VM. On host CLI 0.2.0 or in a hosted session, use the exact URL you configured or approved.

> Open https://example.com/ with VoiceOver. Read the current item, move forward once, and report what VoiceOver says at each step. Close the session and confirm cleanup.

Keep the Safari test window in the foreground. Sessions end after 45 seconds without a command or five minutes total. See [MCP tool calls and cleanup receipts](MAINTENANCE.md#call-the-mcp-tools-directly).

For later local sessions, reuse the same VM and permissions.

- With host CLI 0.3.0 or later, wait for verified cleanup, then request a different URL on the same connection. The plugin ignores previously saved URLs. To restrict a local connection to one page, [use direct stdio with `--test-url`](MAINTENANCE.md#configure-a-named-local-guest).
- If the client times out while macOS starts, run `voiceover-vm start` and reconnect.
- After cleanup, run `voiceover-vm stop` to shut down the working VM. The template stays on your Mac.

### Test a development server on your Mac

Inside the VM, `localhost` points to the guest. Use host CLI 0.4.0 or later to forward a port to your Mac. If you have host CLI 0.3.0 and guest worker 0.2.0, run `brew update` and `brew upgrade accesslint/tap/voiceover-vm`. You can keep your existing template and clone.

Start your app on the Mac and run this command in a separate terminal. Substitute the port your app uses.

```sh
voiceover-vm forward 3000
```

The command starts or reuses the local VM. Follow any SSH prompts for the guest’s `admin` account. Leave the terminal open and ask your agent to test the forwarded page.

> Open http://127.0.0.1:3000/checkout with VoiceOver. Read the first item, then close the session and confirm cleanup.

Press Ctrl-C to stop forwarding. The VM stays running. See [port forwarding](MAINTENANCE.md#forward-a-development-server) for SSH and port troubleshooting.

## Use the hosted MCP

To reuse the approved template, create a separate VM with a new name. Only this clone enrolls in AccessLint.

```sh
voiceover-vm --from-template voiceover-hosted
```

If you skipped template setup, [install the host CLI](#install-tart-and-the-host-cli) and run `voiceover-vm voiceover-hosted`. In that VM, start VoiceOver manually, enable **Allow VoiceOver to be controlled with AppleScript** in **VoiceOver Utility → General**, and [grant the observer Automation and Accessibility access](#grant-permissions-in-the-vm).

To resume an interrupted enrollment, rerun `voiceover-vm voiceover-hosted` with the same VM name.

1. Follow the browser link and sign in to AccessLint. Select a workspace, name the Mac, enter the exact test URL, and choose **Approve Mac**.
2. Wait for the terminal to report that VoiceOver MCP is reachable. Keep the hosted VM running.
3. Add `https://mcp.accesslint.com/mcp` to your client. Sign in with the same user and workspace, then [try a session](#run-a-voiceover-session) with the approved URL.

For Codex, use this command to add the connector in step 3.

```sh
codex mcp add accesslint --url https://mcp.accesslint.com/mcp
```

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
