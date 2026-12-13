import { getDomain } from 'tldts';

export class NavigationBlocked extends Error {
  constructor() {
    super('Navigation outside the starting domain was blocked.');
  }
}

const markPage = `
  const [expected, marker, domain] = arguments;
  if (location.href !== expected) return 'changed';
  if (document.title !== marker) document.title = marker;
  if (!window[marker]) {
    const state = { blocked: false };
    window[marker] = state;
    const check = (event, href) => {
      const url = new URL(href, document.baseURI);
      const host = url.hostname.replace(/\\.$/, '');
      const allowed = domain ? host === domain || host.endsWith('.' + domain) : url.hostname === location.hostname;
      if (allowed && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return;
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
  }
  if (window[marker].blocked) {
    window[marker].blocked = false;
    return 'blocked';
  }
  return 'ready';
`;

type Request = (
  method: string,
  path: string,
  signal?: AbortSignal,
  body?: object,
) => Promise<unknown>;

export function createSiteNavigation(start: URL, marker: string, request: Request) {
  const domain = getDomain(start.hostname, { allowPrivateDomains: true });
  let lastAllowed: string | undefined;

  function allowed(value: unknown) {
    const url = typeof value === 'string' && URL.parse(value);
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      return false;
    }

    return domain
      ? getDomain(url.hostname, { allowPrivateDomains: true }) === domain
      : url.hostname === start.hostname;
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
          if (!lastAllowed) {
            throw new NavigationBlocked();
          }

          if (blocked) {
            await request('POST', '/url', signal, { url: lastAllowed });
          } else {
            await request('POST', '/back', signal, {});
          }
          blocked = true;
          continue;
        }

        const result = await request('POST', '/execute/sync', signal, {
          script: markPage,
          args: [current, marker, domain],
        });
        if (result === 'changed') {
          continue;
        }

        if (result !== 'ready' && result !== 'blocked') {
          throw new Error('Could not verify the Safari automation page.');
        }
        lastAllowed = String(current);
        if (blocked || result === 'blocked') {
          throw new NavigationBlocked();
        }

        return;
      }
      throw new Error('Could not restore the Safari automation page.');
    },
  };
}
