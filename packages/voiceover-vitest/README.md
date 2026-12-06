# AccessLint VoiceOver for Vitest

Use the `withVoiceOver` fixture from `@accesslint/voiceover-vitest` to run Safari VoiceOver sessions in Vitest's Node environment. The fixture opens Safari for your callback, reads speech through the session, and handles cleanup when the callback finishes or the test cancels.

Run on a logged-in Mac with Safari WebDriver enabled. Keep the Safari automation window in the foreground. The runner stops if that window loses focus. [Safari setup and system requirements](../voiceover/README.md#requirements)

Open VoiceOver Companion and load its SDK access grant in the shell that starts Vitest. [Companion setup](../voiceover/README.md#use-the-macos-companion-development-build)

```ts
import { expect, test } from '@accesslint/voiceover-vitest';

test('reads VoiceOver speech', { timeout: 180_000 }, async ({ withVoiceOver }) => {
  await withVoiceOver('https://example.com', async (session) => {
    const initial = await session.currentSpeech();
    const next = await session.move('forward');

    expect(initial ?? next).not.toBeNull();
  });
});
```

Run VoiceOver tests with one worker so they share the desktop in sequence.

```sh
npx vitest run --maxWorkers=1
```
