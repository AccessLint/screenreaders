# VoiceOver regressions

This private Playwright package tests Safari with macOS VoiceOver. The `safari-app` project attaches to a regular Safari window for native keyboard input and cursor observations. The `safari-webdriver` project uses an automation window for the accessible-name cases.

## Run from the checkout

Build the SDK and adapter from the repository root, then run the static checks and the tests for keyboard and VoiceOver cursor matching.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run --filter @accesslint/voiceover build
bun run --filter @accesslint/voiceover-playwright build
npm --prefix tests/voiceover-regressions run check
npm --prefix tests/voiceover-regressions run list
npm --prefix tests/voiceover-regressions test
```

For live tests, use a dedicated graphical Mac with an [SDK access grant](../../packages/voiceover/README.md#use-the-macos-companion-development-build). Grant the companion Accessibility and Automation access to System Events and VoiceOver. In VoiceOver Utility, allow AppleScript control and enable cursor tracking. In Safari, enable **Press Tab to highlight each item on a webpage** and enable the **Site Isolation** feature flag for the cross-site test. Quit Safari before running `safari-app`. Enable Safari WebDriver before running `safari-webdriver`. [VoiceOver cursor tracking](https://support.apple.com/guide/voiceover/vo15534/mac) · [Safari feature flags](https://developer.apple.com/documentation/safari-developer-tools/feature-flag-settings) · [Safari WebDriver setup](https://developer.apple.com/documentation/safari-developer-tools/macos-enabling-webdriver)

```sh
ACCESSLINT_SAFARI_LIVE=1 npm --prefix tests/voiceover-regressions run test:safari-app
ACCESSLINT_SAFARI_LIVE=1 npm --prefix tests/voiceover-regressions run test:safari-webdriver
```

Run the app project first when running both on one desktop. Safari WebDriver can leave the Safari process running after closing the automation window. Playwright writes the HTML report and test output in the package directory.

The [VoiceOver regressions workflow](../../.github/workflows/voiceover-regressions.yml) installs the SDK and adapter tarballs from the checkout into a standalone copy of this package. Each job has its own macOS desktop and archives the report, cursor receipts or transcripts, and runner versions. The job summary links to the standalone screen recording. The regressions, examples, and ARIA-AT workflows share the Safari and VoiceOver CI setup. [Shared CI setup](../../.github/actions/setup-voiceover-ci/action.yml)

## Cases and sources

| Case | Expected behavior |
| --- | --- |
| Cross-site iframe | Keyboard focus and the VoiceOver cursor follow Tab from the parent into and through a cross-site iframe, then back into it with Shift+Tab. [WebKit bug 326906](https://bugs.webkit.org/show_bug.cgi?id=326906) |
| Presentational iframe | VoiceOver reaches and announces buttons under ordinary and presentational frames. [WebKit bug 327457](https://bugs.webkit.org/show_bug.cgi?id=327457) |
| Accessible names | Buttons use the associated checkbox or radio label and the text of the referenced shadow host in their announcements. [Form control labels](https://bugs.webkit.org/show_bug.cgi?id=284774) · [Shadow host labels](https://bugs.webkit.org/show_bug.cgi?id=275222) |
