// @vitest-environment jsdom
import type { Directory } from '@conduit/protocol/network/directory';
import { qualify } from '@conduit/workspace/contracts/machine-id';
import { displayTitleForUrl } from '@conduit/workspace/web-url';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeNetwork, demoDirectory, MACHINES, withOffline } from '../dashboard/network.fake';
import { NetworkStoreContext } from '../shell/seams';
import { personAsked } from './web-target';
import { WebView } from './web-view';

const shell = vi.hoisted(() => ({
  browser: false,
  requestLocalhost: vi.fn(),
  mountBrowserPreview: vi.fn(),
}));
vi.mock('../bridge', () => ({
  isBrowserShell: () => shell.browser,
  requestLocalhost: shell.requestLocalhost,
  mountBrowserPreview: shell.mountBrowserPreview,
  openExternal: vi.fn(),
  subscribe: () => () => {},
}));

const agent = qualify(MACHINES.workstation, 'deploy');
const name = demoDirectory.machines.find((m) => m.id === MACHINES.workstation && 'name' in m);
const machineName = name && 'name' in name ? name.name : '';
const access = (level: 'view' | 'owner'): Directory => ({
  ...demoDirectory,
  sessions: demoDirectory.sessions.map((s) =>
    s.session === 'deploy' ? { ...s, access: level } : s,
  ),
});

let root: Root;
let host: HTMLElement;
let network: ReturnType<typeof createFakeNetwork>;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  shell.browser = false;
  shell.requestLocalhost.mockReset();
  shell.requestLocalhost.mockImplementation(async (machine: string, session: string) => ({
    ok: true,
    value: { partition: `conduit-localhost:1:${machine}:${session}` },
  }));
  shell.mountBrowserPreview.mockReset();
  shell.mountBrowserPreview.mockImplementation(async () => () => {});
  network = createFakeNetwork();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const show = (url: string, sessionId = agent) =>
  act(async () =>
    root.render(
      <NetworkStoreContext value={network.store}>
        <WebView url={url} sessionId={sessionId} />
      </NetworkStoreContext>,
    ),
  );
const guest = () => host.querySelector('webview');
const bar = () => host.querySelector<HTMLInputElement>('.webview__address');
const message = () => host.querySelector('.webview__error-title')?.textContent;
const button = (label: string) =>
  [...host.querySelectorAll('button')].find(
    (item) => item.textContent === label || item.title === label,
  );
const click = (label: string) => act(async () => button(label)?.click());
async function type(value: string) {
  const field = bar();
  if (!field) throw Error('no address bar');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
}

describe('Desktop', () => {
  it('mounts no page before its partition, then the real address beside the machine’s name', async () => {
    let answer: (value: unknown) => void = () => {};
    shell.requestLocalhost.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    await show('http://127.0.0.1:5173/notes?q=1');
    expect(shell.requestLocalhost).toHaveBeenCalledExactlyOnceWith(MACHINES.workstation, 'deploy');
    expect(guest()).toBeNull();
    await act(async () => answer({ ok: true, value: { partition: 'conduit-localhost:p' } }));
    expect(guest()?.getAttribute('src')).toBe('http://localhost:5173/notes?q=1');
    expect(guest()?.getAttribute('partition')).toBe('conduit-localhost:p');
    expect(bar()?.value).toBe('localhost:5173/notes?q=1');
    expect(host.querySelector('.webview__machine')?.textContent).toBe(machineName);
    // It would open this computer's own localhost.
    expect(button('Open in system browser')).toBeUndefined();
  });

  it.each([
    ['view access', () => access('view'), () => 'You need Control to open this page'],
    [
      'an offline machine',
      () => withOffline(demoDirectory, MACHINES.workstation),
      () => `${machineName} is offline`,
    ],
  ])('says why with %s and asks for nothing', async (_label, directory, words) => {
    network.set(directory());
    await show('http://localhost:5173/');
    expect(message()).toBe(words());
    expect(button('Try again')).toBeDefined();
    expect(guest()).toBeNull();
    expect(shell.requestLocalhost).not.toHaveBeenCalled();
  });

  it('says in words why a page didn’t load, and copies the code', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await show('http://localhost:5173/');
    await act(async () => {
      guest()?.dispatchEvent(
        Object.assign(new Event('did-fail-load'), {
          isMainFrame: true,
          errorCode: -312,
          errorDescription: 'ERR_UNSAFE_PORT',
          validatedURL: 'http://localhost:1/',
        }),
      );
    });
    expect(message()).toBe('This page didn’t load');
    expect(host.querySelector('.webview__error')?.textContent).toContain('That port is blocked.');
    expect(host.querySelector('.webview__error')?.textContent).not.toContain('ERR_');
    await click('Copy error code');
    expect(writeText).toHaveBeenCalledWith('ERR_UNSAFE_PORT (-312)');
  });

  it('says that https doesn’t work, with nothing to try again', async () => {
    await show('https://localhost:5173/');
    expect(message()).toBe('Pages on another machine open over http');
    expect(button('Try again')).toBeUndefined();
    expect(guest()).toBeNull();
    await type('http://localhost:5173/');
    expect(guest()?.getAttribute('src')).toBe('http://localhost:5173/');
  });

  it.each([
    ['no_access', 'You need Control to open this page'],
    ['offline', ''],
  ])('shows a refusal of %s from the app, and Try again asks again', async (refused, words) => {
    shell.requestLocalhost.mockImplementationOnce(async () => ({ ok: true, value: { refused } }));
    await show('http://localhost:5173/');
    expect(message()).toBe(words || `${machineName} is offline`);
    expect(guest()).toBeNull();
    await click('Try again');
    expect(guest()).not.toBeNull();
  });

  it('closes the page when Control is lost, and offers Try again when it is back', async () => {
    await show('http://localhost:5173/');
    expect(guest()).not.toBeNull();
    await act(async () => network.set(access('view')));
    expect(guest()).toBeNull();
    expect(message()).toBe('You need Control to open this page');
    await act(async () => network.set(demoDirectory));
    expect(guest()).toBeNull();
    await click('Try again');
    expect(guest()).not.toBeNull();
    expect(shell.requestLocalhost).toHaveBeenCalledTimes(2);
  });

  /** jsdom knows nothing of the guest, so give it what Reload drives. */
  async function loaded() {
    const reload = vi.fn();
    Object.assign(guest() ?? {}, { reload, canGoBack: () => false, canGoForward: () => false });
    await act(async () => void guest()?.dispatchEvent(new Event('did-stop-loading')));
    return reload;
  }

  it('asks for the offer again before Reload reloads an agent’s page', async () => {
    await show('http://localhost:5173/');
    const reload = await loaded();
    let answer: (value: unknown) => void = () => {};
    shell.requestLocalhost.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    await click('Reload');
    expect(shell.requestLocalhost).toHaveBeenCalledTimes(2);
    expect(reload).not.toHaveBeenCalled();
    await act(async () => answer({ ok: true, value: { partition: 'conduit-localhost:p' } }));
    expect(reload).toHaveBeenCalledOnce();
  });

  it.each([
    ['no_access', () => 'You need Control to open this page'],
    ['offline', () => `${machineName} is offline`],
  ])('shows why, not a blank page, when Reload finds %s', async (refused, words) => {
    await show('http://localhost:5173/');
    const reload = await loaded();
    shell.requestLocalhost.mockImplementation(async () => ({ ok: true, value: { refused } }));
    await click('Reload');
    expect(message()).toBe(words());
    expect(guest()).toBeNull();
    expect(reload).not.toHaveBeenCalled();
  });

  it('keeps a typed loopback address on that machine and lets a public one leave it', async () => {
    await show('http://localhost:5173/');
    const first = guest();
    await type('127.0.0.1:8080/x');
    expect(guest()).toBe(first);
    expect(guest()?.getAttribute('src')).toBe('http://localhost:8080/x');
    await type('example.com/docs');
    expect(guest()?.getAttribute('src')).toBe('https://example.com/docs');
    expect(guest()?.getAttribute('partition')).toBe('persist:webview');
    expect(host.querySelector('.webview__machine')).toBeNull();
    await type('localhost:9000');
    expect(guest()?.getAttribute('partition')).toMatch(/^conduit-localhost:/);
    expect(guest()?.getAttribute('src')).toBe('http://localhost:9000/');
  });

  it('loads a public address of a remote agent, and any address of a local one, as before', async () => {
    await show('https://example.com/');
    expect(guest()?.getAttribute('partition')).toBe('persist:webview');
    expect(button('Open in system browser')).toBeDefined();
    await show('http://localhost:5173/', 's1');
    expect(guest()?.getAttribute('partition')).toBe('persist:webview');
    expect(guest()?.getAttribute('src')).toBe('http://localhost:5173/');
    expect(shell.requestLocalhost).not.toHaveBeenCalled();
  });
});

describe('a private address an agent on another machine asks for, on Desktop', () => {
  const router = 'http://192.168.1.1/setup';
  const link = () => host.querySelector<HTMLAnchorElement>('a.webview__link');

  it('is a link until the person clicks it, then loads directly', async () => {
    await show(router);
    expect(guest()).toBeNull();
    expect(link()?.textContent).toBe(router);
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    await act(async () => void link()?.dispatchEvent(click));
    // Not a second window: the tab itself loads it.
    expect(click.defaultPrevented).toBe(true);
    expect(guest()?.getAttribute('src')).toBe(router);
    expect(guest()?.getAttribute('partition')).toBe('persist:webview');
    expect(shell.requestLocalhost).not.toHaveBeenCalled();
  });

  it('loads when the person asks for the same address while the link is showing', async () => {
    const other = 'http://192.168.1.9/';
    await show(other);
    await act(async () => personAsked(agent, other));
    expect(guest()?.getAttribute('src')).toBe(other);
  });

  it('loads when the person typed it in the tab’s bar', async () => {
    await show('https://example.com/');
    await type('http://printer.local/');
    expect(guest()?.getAttribute('src')).toBe('http://printer.local/');
  });

  it('loads when the person typed it over a page of the agent’s machine', async () => {
    await show('http://localhost:5173/');
    await type('http://192.168.1.2/');
    expect(guest()?.getAttribute('src')).toBe('http://192.168.1.2/');
  });

  it('is unchanged for a local agent', async () => {
    await show(router, 's1');
    expect(guest()?.getAttribute('src')).toBe(router);
  });
});

describe('browser', () => {
  beforeEach(() => {
    shell.browser = true;
  });

  it('leaves a link for a public page, because a new tab needs a click', async () => {
    const open = vi.spyOn(window, 'open');
    await show('https://example.com/x');
    const link = host.querySelector('a');
    expect(link?.href).toBe('https://example.com/x');
    expect(link?.target).toBe('_blank');
    expect(link?.rel).toBe('noopener noreferrer');
    expect(guest()).toBeNull();
    expect(open).not.toHaveBeenCalled();
  });

  it('frames the agent’s page over the preview worker and closes it with access', async () => {
    const dispose = vi.fn();
    shell.mountBrowserPreview.mockImplementation(async () => dispose);
    await show('http://localhost:5173/notes?q=1#top');
    await vi.waitFor(() => expect(shell.mountBrowserPreview).toHaveBeenCalledOnce());
    const [frame, target, path] = shell.mountBrowserPreview.mock.calls[0];
    expect(frame).toBe(host.querySelector('iframe'));
    expect(target).toEqual({ kind: 'localhost', session: agent, port: 5173 });
    expect(path).toBe('/notes?q=1#top');
    expect(bar()?.value).toBe('localhost:5173/notes?q=1#top');
    expect(host.querySelector('.webview__machine')?.textContent).toBe(machineName);
    await act(async () => network.set(access('view')));
    expect(dispose).toHaveBeenCalledOnce();
    expect(host.querySelector('iframe')).toBeNull();
    expect(message()).toBe('You need Control to open this page');
  });

  it('names the tab as the framed page does, and by its address when the page gives none', async () => {
    const onTitle = vi.fn();
    await act(async () =>
      root.render(
        <NetworkStoreContext value={network.store}>
          <WebView url="http://localhost:5173/notes" sessionId={agent} onTitle={onTitle} />
        </NetworkStoreContext>,
      ),
    );
    await vi.waitFor(() => expect(shell.mountBrowserPreview).toHaveBeenCalledOnce());
    const tell = shell.mountBrowserPreview.mock.calls[0][4];
    tell('My notes');
    expect(onTitle).toHaveBeenLastCalledWith('My notes');
    tell('');
    expect(onTitle).toHaveBeenLastCalledWith(displayTitleForUrl('http://localhost:5173/notes'));
  });

  it('says the page didn’t load where the shell has no previews', async () => {
    shell.mountBrowserPreview.mockImplementation(() => {
      throw new Error('Browser previews are unavailable.');
    });
    await show('http://localhost:5173/');
    expect(message()).toBe('This page didn’t load');
  });

  it('offers Try again when the frame can’t be opened', async () => {
    shell.mountBrowserPreview.mockRejectedValueOnce(new Error('offline'));
    await show('http://localhost:5173/');
    await vi.waitFor(() => expect(message()).toBe('This page didn’t load'));
    await click('Try again');
    await vi.waitFor(() => expect(shell.mountBrowserPreview).toHaveBeenCalledTimes(2));
    expect(host.querySelector('iframe')).not.toBeNull();
  });
});
