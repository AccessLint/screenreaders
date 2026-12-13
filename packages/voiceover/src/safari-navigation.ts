import { readFileSync } from 'node:fs';
import { getDomain } from 'tldts';

export class NavigationBlocked extends Error {
  constructor() {
    super('Navigation outside the starting domain was blocked.');
  }
}

function navigationGuard() {
  const bundle = readFileSync(require.resolve('tldts/dist/index.cjs.min.js'), 'utf8');

  return `
    const suffixes = {};
    (function (exports) {
      ${bundle}
    })(suffixes);
    const state = { blocked: false };
    window[marker] = state;
    const check = (event, href) => {
      const url = URL.parse(href, document.baseURI);
      if (url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) {
        const site = suffixes.getDomain(url.hostname, { allowPrivateDomains: true }) ?? url.hostname;
        if (site === domain) return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      state.blocked = true;
    };
    window.addEventListener('click', event => {
      const link = event.composedPath().find(node => node.matches?.('a[href], area[href]'));
      if (link) check(event, link.href);
    }, true);
    window.addEventListener('submit', event => {
      const button = event.submitter;
      check(event, button?.hasAttribute('formaction') ? button.formAction : event.target.action);
    }, true);
    window.navigation?.addEventListener('navigate', event => check(event, event.destination.url));
  `;
}

function markPage(install = "return 'unmarked';") {
  return `
    const [expected, marker, domain] = arguments;
    if (location.href !== expected) return 'changed';
    if (!window[marker]) {
      ${install}
    }
    if (document.title !== marker) document.title = marker;
    if (window[marker].blocked) {
      window[marker].blocked = false;
      return 'blocked';
    }
    return 'ready';
  `;
}

type Request = (
  method: string,
  path: string,
  signal?: AbortSignal,
  body?: object,
) => Promise<unknown>;

export function createSiteNavigation(start: URL, marker: string, request: Request) {
  const domain = getDomain(start.hostname, { allowPrivateDomains: true }) ?? start.hostname;
  const install = markPage(navigationGuard());
  let lastAllowed: string | undefined;

  function allowed(value: unknown): value is string {
    const url = typeof value === 'string' && URL.parse(value);
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      return false;
    }

    return (getDomain(url.hostname, { allowPrivateDomains: true }) ?? url.hostname) === domain;
  }

  return {
    get href() {
      return lastAllowed;
    },
    async verify(signal?: AbortSignal) {
      let blocked = false;
      for (let attempt = 0; attempt < 3; attempt++) {
        const current = await request('GET', '/url', signal);
        if (!allowed(current)) {
          if (!lastAllowed || blocked) {
            throw new NavigationBlocked();
          }

          await request('POST', '/back', signal, {});
          if ((await request('GET', '/url', signal)) !== lastAllowed) {
            await request('POST', '/url', signal, { url: lastAllowed });
          }
          blocked = true;
          continue;
        }

        const mark = (script: string) =>
          request('POST', '/execute/sync', signal, { script, args: [current, marker, domain] });
        let result = await mark(blocked || current !== lastAllowed ? install : markPage());
        if (result === 'unmarked') {
          result = await mark(install);
        }

        if (result === 'changed') {
          continue;
        }

        if (result !== 'ready' && result !== 'blocked') {
          throw new Error('Could not verify the Safari automation page.');
        }
        lastAllowed = current;
        if (blocked || result === 'blocked') {
          throw new NavigationBlocked();
        }

        return;
      }
      if (blocked) {
        throw new NavigationBlocked();
      }
      throw new Error('Could not restore the Safari automation page.');
    },
  };
}
