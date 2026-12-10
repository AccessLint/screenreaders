# VoiceOver ARIA-AT

This private Playwright package runs selected W3C ARIA and Assistive Technologies (ARIA-AT) cases in Safari with macOS VoiceOver. The specs check the required name, role, and state announcements when navigating with Tab and Shift+Tab, and state-change announcements when activating with VO+Space.

- The two-state checkbox covers checked and unchecked states. [Two-state checkbox plan](https://aria-at.netlify.app/review/apg/checkbox.html)
- The mixed-state checkbox covers navigation to the partially checked state and all three transitions among mixed, checked, and unchecked. [Mixed-state checkbox plan](https://aria-at.netlify.app/review/apg/checkbox-tri-state.html)
- The Notifications switch covers on and off states. [Switch plan](https://aria-at.netlify.app/review/apg/switch.html)
- The FAQ disclosure buttons cover expanded and collapsed states. [FAQ disclosure plan](https://aria-at.netlify.app/review/apg/disclosure-faq.html)

## Run from the checkout

From the repository root, build the SDK and adapter and check suite discovery.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run --filter @accesslint/voiceover build
bun run --filter @accesslint/voiceover-playwright build
npm --prefix tests/voiceover-aria-at run check
npm --prefix tests/voiceover-aria-at run list
```

For live tests, use a dedicated graphical Mac with an [SDK access grant](../../packages/voiceover/README.md#use-the-macos-companion-development-build). Grant the companion Accessibility and Automation access to System Events and VoiceOver. In VoiceOver Utility, allow AppleScript control and enable cursor tracking. In Safari, enable **Press Tab to highlight each item on a webpage**, then quit Safari so the test fixture can open its own instance. [VoiceOver AppleScript setting](https://support.apple.com/guide/voiceover/cpvougen/mac) · [VoiceOver cursor tracking](https://support.apple.com/guide/voiceover/vo15534/mac)

Each run downloads the reference selected by each W3C ARIA-AT plan at the latest upstream revision. Safari loads the resulting local snapshots.

```sh
ACCESSLINT_SAFARI_LIVE=1 npm --prefix tests/voiceover-aria-at test
```

Set `ACCESSLINT_SCREEN_RECORDING` to an absolute `.mov` path to record the main display for the full live test run. The recorder needs macOS Screen Recording permission.

The [VoiceOver ARIA-AT workflow](../../.github/workflows/voiceover-aria-at.yml) installs the SDK and adapter built from the checkout into a standalone copy of the suite. It runs one worker on a dedicated Mac and archives the Playwright report, per-step receipts, and runner versions. The job summary links to the standalone screen recording. It runs on pull requests that touch the suite and supports manual dispatch.

## Published results

The [results site](https://accesslint.github.io/screenreaders/) shows the latest published run from `main`, with the Playwright report, runner versions, and original `.mov` recording. A report can be published when assertions fail. Each workflow run has its own downloadable artifacts in GitHub Actions.

To enable publishing, choose **GitHub Actions** in the repository's **Settings → Pages** and restrict the `github-pages` environment to `main`. Then run **VoiceOver ARIA-AT** on `main` from the Actions tab. Later pushes to `main` that affect the suite or site publish automatically. To retry publishing, dispatch a fresh run on `main`. Reruns of existing workflow runs produce Actions artifacts. The deployment job summary links to the site.

To preview the Astro UI locally, run `npm --prefix sites/aria-at ci` and `npm --prefix sites/aria-at run dev` from the repository root. Copy a Playwright report directory and its matching `runner-versions.txt` and `voiceover-aria-at.mov` into `sites/aria-at/public/` to preview the results together.

## Fixture source

The preparation command resolves the latest ARIA-AT commit and downloads each plan's reference HTML and its local JavaScript and CSS. Each snapshot in `.cache/aria-at` records the revision used. The fixture server omits the shared APG site assets and W3C site stylesheet so the examples can run offline. Each attempt opens the example in a fresh Safari session. Tests use Tab and Shift+Tab to position both cursors and use VO+Space to change control state. When the automation overlay interrupts a case, the suite opens a new session and replays the case once. [Fixture sources and licenses](fixtures/aria-at/NOTICE)
