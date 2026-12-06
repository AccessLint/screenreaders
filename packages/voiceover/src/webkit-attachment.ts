import { randomUUID } from 'node:crypto';

interface WebKitBrowserContext {
  pages(): PlaywrightWebKitPage[];
  browser(): {
    browserType(): { name(): string };
    contexts(): WebKitBrowserContext[];
  } | null;
}

/** The subset of Playwright's Page used to identify a local headed WebKit window. */
export interface PlaywrightWebKitPage {
  url(): string;
  isClosed(): boolean;
  context(): WebKitBrowserContext;
  bringToFront(): Promise<void>;
  evaluate<Result, Arg>(fn: (arg: Arg) => Result, arg: Arg): Promise<Result>;
}

export function createWebKitAttachment(page: PlaywrightWebKitPage) {
  const marker = 'AccessLint VoiceOver ' + randomUUID();
  const context = page.context();
  const browser = context.browser();

  let originalTitle: string | undefined;
  let restoration: Promise<boolean> | undefined;

  function verify() {
    const contexts = browser?.contexts();
    const pages = context.pages();

    if (
      browser?.browserType().name() !== 'webkit' ||
      page.isClosed() ||
      contexts?.length !== 1 ||
      contexts[0] !== context ||
      pages.length !== 1 ||
      pages[0] !== page
    ) {
      throw new Error(
        'VoiceOver requires a single open page in a local headed Playwright WebKit browser.',
      );
    }
  }

  return {
    marker,
    verify,

    async identify() {
      verify();
      await page.bringToFront();

      originalTitle = await page.evaluate((titleMarker) => {
        const title = document.title;
        document.title = titleMarker;
        return title;
      }, marker);
    },

    restoreTitle() {
      const title = originalTitle;

      if (restoration) return restoration;
      if (title === undefined || page.isClosed()) return Promise.resolve(false);

      // This Page still identifies the original tab, even if another tab has opened.
      restoration = page.evaluate(
        ({ marker, title }) => {
          if (document.title !== marker) return false;

          document.title = title;
          return true;
        },
        { marker, title },
      );

      return restoration;
    },
  };
}
