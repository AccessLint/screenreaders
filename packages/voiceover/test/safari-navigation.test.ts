import { expect, test } from 'bun:test';
import { runInNewContext } from 'node:vm';
import { createSiteNavigation, NavigationBlocked } from '../src/safari-navigation';

function fixture(start = 'https://www.example.co.uk/') {
  let current = new URL(start);
  let previous = current;
  let window = new EventTarget();
  const document = { title: 'Home' };
  const marked: string[] = [];
  const site = createSiteNavigation(current, 'marker', async (method, path, _, body) => {
    if (path === '/url') {
      if (method === 'POST') {
        current = new URL((body as { url: string }).url);
        window = new EventTarget();
      }

      return current.href;
    }

    if (path === '/back') {
      current = previous;
      window = new EventTarget();

      return;
    }
    expect(path).toBe('/execute/sync');
    const { script, args } = body as { script: string; args: unknown[] };
    marked.push(current.href);

    return runInNewContext(`(function () { ${script} }).apply(window, args)`, {
      args,
      window,
      document,
      URL,
      location: current,
    });
  });

  return {
    site,
    document,
    marked,
    navigate(url: string, replace = false) {
      if (!replace) {
        previous = current;
      }
      current = new URL(url);
      document.title = 'New page';
      window = new EventTarget();
    },
    click(href: string) {
      const event = new Event('click', { cancelable: true });
      event.composedPath = () => [Object.assign(new EventTarget(), { matches: () => true, href })];

      return window.dispatchEvent(event);
    },
    submit(action: string) {
      const event = new Event('submit', { cancelable: true });
      Object.defineProperty(event, 'target', { value: { action } });

      return window.dispatchEvent(event);
    },
  };
}

test('the original domain, sibling and nested subdomains keep the marker and current URL', async () => {
  const { site, document, navigate, click } = fixture();
  await site.verify();
  for (const url of [
    'https://www.example.co.uk/path?a=1#heading',
    'https://example.co.uk/',
    'https://app.example.co.uk/account',
    'https://team.app.example.co.uk/',
  ]) {
    expect(click(url)).toBe(true);
    navigate(url);
    await site.verify();
    expect(document.title).toBe('marker');
    expect(site.href).toBe(url);
  }
});

test.each([
  ['https://www.example.co.uk/', 'https://other.co.uk/'],
  ['https://example.com/', 'https://notexample.com/'],
  ['https://example.com/', 'https://example.com.other.test/'],
  ['https://example.com/', 'https://user:password@example.com/'],
  ['https://example.com/', 'file:///tmp/other'],
  ['https://one.github.io/', 'https://two.github.io/'],
  ['https://www.amazonaws.com/', 'https://mybucket.s3.amazonaws.com/'],
  ['http://127.0.0.1:3000/', 'http://127.0.0.2:3000/'],
  ['http://localhost/', 'http://other/'],
])(
  'blocks a link from %s to %s before navigation and allows another command',
  async (start, url) => {
    const { site, click } = fixture(start);
    await site.verify();
    expect(click(url)).toBe(false);
    await expect(site.verify()).rejects.toBeInstanceOf(NavigationBlocked);
    await site.verify();
    expect(site.href).toBe(start);
  },
);

test('a form cannot submit to a private suffix nested under the starting domain', async () => {
  const { site, submit } = fixture('https://www.amazonaws.com/');
  await site.verify();
  expect(submit('https://mybucket.s3.amazonaws.com/')).toBe(false);
  await expect(site.verify()).rejects.toBeInstanceOf(NavigationBlocked);
  expect(submit('https://app.amazonaws.com/')).toBe(true);
  await site.verify();
});

test('an external redirect returns to the last allowed page without marking the destination', async () => {
  const { site, navigate, marked } = fixture();
  const account = 'https://app.example.co.uk/account';
  await site.verify();
  navigate(account);
  await site.verify();
  navigate('https://outside.example/');
  await expect(site.verify()).rejects.toBeInstanceOf(NavigationBlocked);
  expect(marked).toEqual(['https://www.example.co.uk/', account, account]);
  await site.verify();
  expect(site.href).toBe(account);
});

test('an off-site startup redirect cannot establish a new domain', async () => {
  const { site, navigate, marked } = fixture();
  navigate('https://outside.example/');
  await expect(site.verify()).rejects.toBeInstanceOf(NavigationBlocked);
  expect(marked).toEqual([]);
});

test('restores the last allowed page when an external redirect replaced its history entry', async () => {
  const { site, navigate } = fixture();
  const account = 'https://app.example.co.uk/account';
  await site.verify();
  navigate(account);
  await site.verify();
  navigate('https://outside.example/', true);
  await expect(site.verify()).rejects.toBeInstanceOf(NavigationBlocked);
  await site.verify();
  expect(site.href).toBe(account);
});
