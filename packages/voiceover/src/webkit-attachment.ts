import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { Browser } from 'playwright';
import type { createDesktopJournal } from './desktop-lock';

const browserTimeoutMs = 30_000;
const titleRestoreMs = 5_000;

interface WebKitBrowserContext {
  pages(): PlaywrightWebKitPage[];
  browser(): {
    browserType(): { name(): string };
    contexts(): WebKitBrowserContext[];
  } | null;
}

/** The Playwright page interface accepted by the WebKit attachment API. */
export interface PlaywrightWebKitPage {
  url(): string;
  isClosed(): boolean;
  context(): WebKitBrowserContext;
  bringToFront(): Promise<void>;
  evaluate<Result, Arg>(fn: (arg: Arg) => Result, arg: Arg): Promise<Result>;
}

async function waitForWebKit<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  let abort: () => void = () => {};
  const cancelled = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
  try {
    return await Promise.race([operation, cancelled]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

type BrowserJournal = Pick<
  ReturnType<typeof createDesktopJournal>,
  'recordBrowser' | 'recordBrowserClosed'
>;

export function createWebKitTarget(
  target: { page: PlaywrightWebKitPage } | { url: string; handleProcessSignals: boolean },
) {
  let launch: Promise<Browser> | undefined;
  let attachment: ReturnType<typeof createWebKitAttachment> | undefined;

  function verify() {
    if (!attachment) throw new Error('The Playwright page has not been identified.');
    attachment.verify();
  }

  return {
    async identify(journal: BrowserJournal, signal: AbortSignal) {
      signal.throwIfAborted();
      let page: PlaywrightWebKitPage;
      if ('page' in target) {
        journal.recordBrowser('playwright-owned');
        page = target.page;
      } else {
        const { webkit } = await waitForWebKit(import('playwright'), signal);
        if (!existsSync(webkit.executablePath())) {
          throw new Error('Install Playwright WebKit with npx playwright install webkit.');
        }
        signal.throwIfAborted();
        journal.recordBrowser('pending');
        launch = webkit.launch({
          headless: false,
          timeout: browserTimeoutMs,
          handleSIGINT: target.handleProcessSignals,
          handleSIGTERM: target.handleProcessSignals,
        });
        const browser = await waitForWebKit(launch, signal);
        signal.throwIfAborted();
        const ownedPage = await waitForWebKit(browser.newPage(), signal);
        signal.throwIfAborted();
        await waitForWebKit(ownedPage.goto(target.url, { timeout: browserTimeoutMs }), signal);
        page = ownedPage;
      }

      signal.throwIfAborted();
      attachment = createWebKitAttachment(page);
      await attachment.identify(signal);

      return attachment.marker;
    },

    async confirm(signal: AbortSignal) {
      if (!attachment || !(await attachment.restoreTitle(signal))) {
        throw new Error(
          'The WebKit page title changed before VoiceOver attachment could be confirmed.',
        );
      }
      verify();
    },

    verify,

    async close(journal: BrowserJournal) {
      if (launch) {
        // An aborted startup may still receive a browser handle. Close it when it arrives.
        // A rejected launch leaves the journal pending until teardown can be verified.
        const closed = launch.then(
          async (browser) => {
            await browser.close();

            return true;
          },
          () => false,
        );
        if (await waitForWebKit(closed, AbortSignal.timeout(browserTimeoutMs))) {
          journal.recordBrowserClosed();
        }
      } else {
        await attachment?.restoreTitle(AbortSignal.timeout(titleRestoreMs));
      }
    },
  };
}

function createWebKitAttachment(page: PlaywrightWebKitPage) {
  const marker = 'AccessLint VoiceOver ' + randomUUID();
  const titleMarker = { marker, key: 'com.accesslint.voiceover.title-marker' };
  const context = page.context();
  const browser = context.browser();

  let marking: Promise<void> | undefined;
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

    async identify(signal: AbortSignal) {
      verify();
      signal.throwIfAborted();

      marking = page.evaluate(({ marker, key }) => {
        const property = Symbol.for(key);
        const saved: unknown = Reflect.get(document, property);
        if (
          saved &&
          typeof saved === 'object' &&
          'marker' in saved &&
          saved.marker === document.title
        ) {
          throw new Error('A previous VoiceOver attachment still has a temporary page title.');
        }
        Object.defineProperty(document, property, {
          configurable: true,
          value: { marker, originalTitle: document.title },
        });
        document.title = marker;
      }, titleMarker);
      await waitForWebKit(marking, signal);
    },

    restoreTitle(signal: AbortSignal) {
      if (!marking || page.isClosed()) return Promise.resolve(false);

      // Queue restoration even when cancellation arrived before the title change returned.
      restoration ??= marking
        .catch(() => {})
        .then(() =>
          page.evaluate(({ marker, key }) => {
            const property = Symbol.for(key);
            const saved: unknown = Reflect.get(document, property);
            if (
              !saved ||
              typeof saved !== 'object' ||
              !('marker' in saved) ||
              saved.marker !== marker
            ) {
              return false;
            }
            Reflect.deleteProperty(document, property);
            if (
              document.title !== marker ||
              !('originalTitle' in saved) ||
              typeof saved.originalTitle !== 'string'
            ) {
              return false;
            }

            document.title = saved.originalTitle;

            return true;
          }, titleMarker),
        );

      return waitForWebKit(restoration, signal);
    },
  };
}
