# VoiceOver ARIA-AT

This private Playwright package runs selected W3C ARIA and Assistive Technologies (ARIA-AT) cases in Safari with macOS VoiceOver. The two-state checkbox spec checks how Tab and Shift+Tab announce the name, role, and state in both states, and how VO+Space announces each state change. [VoiceOver command matrix](https://github.com/w3c-cg/aria-at/blob/7e13515e788f9873fef983185e51d3f7aeca7edd/tests/apg/checkbox/data/voiceover_macos-commands.csv) · [Assertions](https://github.com/w3c-cg/aria-at/blob/7e13515e788f9873fef983185e51d3f7aeca7edd/tests/apg/checkbox/data/assertions.csv)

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

```sh
ACCESSLINT_SAFARI_LIVE=1 npm --prefix tests/voiceover-aria-at test
```

The [VoiceOver ARIA-AT workflow](../../.github/workflows/voiceover-aria-at.yml) installs the SDK and adapter built from the checkout into a standalone copy of the suite. It runs one worker on a dedicated Mac and archives the Playwright report, per-step receipts, and runner versions. The job summary links to the standalone screen recording. It runs on pull requests that touch the suite and supports manual dispatch.

## Fixture source

The local checkbox fixture derives from *Checkbox Example (Two State)*, Copyright © 2025 W3C®. It retains the checkbox labels, roles, and tab order from the pinned ARIA-AT reference. It resets the controls and focuses the heading within the same Safari document for each case, keeping the window title stable. Real Tab presses establish the starting control. The spec names the six selected macOS VoiceOver cases using the upstream test IDs. [Pinned reference fixture](https://github.com/w3c-cg/aria-at/blob/7e13515e788f9873fef983185e51d3f7aeca7edd/tests/apg/checkbox/reference/2025-10-2_121011/checkbox.html) · [W3C license](https://www.w3.org/copyright/document-license-2023/) · [W3C Software License](https://www.w3.org/Consortium/Legal/2015/copyright-software-and-document)
