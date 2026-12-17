# Set up a Mac for hosted Screen Reader Lab

Use the hosted runtime ZIP on an Apple silicon Mac that supports a macOS 27 guest. The archive includes Tart, Bun, the worker, the VoiceOver observer and Cloudflare's tunnel client.

A fresh macOS image download is 32.06 GB. Setup keeps the `accesslint-voiceover-hosted` VM and its image cache in `~/Library/Application Support/AccessLint/VoiceOverVM/hosted`. All hosted commands use this directory, independently of your shell’s `TART_HOME` and other Tart installations. Keep personal data out of the test VM.

## Prepare the guest

Extract the ZIP to a permanent folder. Open Terminal in that folder on the Mac and run

```sh
./scripts/screen-reader-lab hosted setup
```

Approve these permissions **inside the virtual Mac**.

1. In System Settings → Privacy & Security → Automation, allow AccessLint VoiceOver Observer to control VoiceOver.
2. Grant the observer Accessibility access, labeled Device Control and Data Access on macOS 27.2.
3. In VoiceOver Utility → General, allow VoiceOver to be controlled with AppleScript.
4. For live preview, allow AccessLint VoiceOver Observer under Privacy & Security → Screen & System Audio Recording.

Hosted setup always includes live preview. Setup verifies the VoiceOver cursor and Screen Recording permission before you pair the VM. Repeat setup if interrupted. Choose **Watch live** during a session to start viewing it.

## Pair and connect

Run this command on the host Mac.

```sh
./scripts/screen-reader-lab hosted connect
```

Enter the code shown in Terminal in AccessLint under **Settings → Connect a Mac**. Approve the Mac, choose the workspace and allow the specific websites you want to test. Keep the code out of chat. The worker runs as a background service in the signed-in guest account. Wait for the connection check to succeed before closing Terminal.

If DNS can’t resolve a new AccessLint tunnel address, the worker retries the public connection check using Cloudflare DNS over HTTPS. This lookup is limited to the generated AccessLint tunnel hostname and leaves system DNS settings unchanged. If the lookup still fails, keep the virtual Mac signed in and run `./scripts/screen-reader-lab hosted doctor` again in a few minutes.

Keep the host awake and the guest signed in. Authorize the hosted MCP connection with the same AccessLint user and workspace. Use an approved URL reachable from the VM. For localhost forwarding, use the separate local developer runtime.

Hosted commands and session results travel through AccessLint and the outbound tunnel. Use synthetic test data. The chat client can receive URLs, page text, VoiceOver speech and typed test text.

## Manage the service

If you use Screen Reader Lab for Mac, open the updated app to check the virtual Mac and install the matching VoiceOver tools. The app waits for tests to finish and keeps your approved websites and pairing. A paused connection stays paused until you choose **Resume**. If you see **Waiting for DNS**, choose **Check Again**.

Run commands from the extracted folder on the Mac. Let active sessions close and verify cleanup before pausing, stopping or upgrading.

| Command | Effect |
| --- | --- |
| `./scripts/screen-reader-lab hosted doctor` | Check the VoiceOver cursor, installed service and tunnel. |
| `./scripts/screen-reader-lab hosted pause` | Stop the worker and tunnel while retaining the pairing. |
| `./scripts/screen-reader-lab hosted stop` | Pause the worker and shut down the VM. The VM and its data remain on disk. |
| `./scripts/screen-reader-lab hosted connect` | Start or resume the worker using the saved pairing. |
| `./scripts/screen-reader-lab hosted connect --renew` | Pair again after disconnecting the previous registration in AccessLint. |

To disconnect, pause the service and choose **Disconnect Mac** in AccessLint. To reconnect in Screen Reader Lab for Mac, open the app, resume if prompted and choose **Pair Again**. Enter the new code and approve websites in AccessLint. The virtual Mac stays in place.

To change versions with the standalone CLI, pause the worker, extract the desired version to a separate folder, then run setup and connect from there. Keep the previous folder for rollback.
