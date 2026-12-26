// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const shell = vi.hoisted(() => ({ desktop: false }));
vi.mock('../bridge', () => ({
  isHosted: true,
  personAsks: () => {},
  get isDesktop() {
    return shell.desktop;
  },
}));

import { FolderBrowser, type FolderBrowserProps } from './folder-browser';
import { createFakeMachine, type FakeMachine } from './folder-calls.fake';

class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const WORK = '/home/alex/work';
let host: HTMLDivElement;
let root: Root;
const onChoose = vi.fn();
const onBack = vi.fn();
const onHiddenChange = vi.fn();

const settle = () => act(async () => vi.advanceTimersByTimeAsync(0));
const pass = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));

async function show(fake: FakeMachine, over: Partial<FolderBrowserProps> = {}) {
  await act(async () =>
    root.render(
      <FolderBrowser
        calls={fake.calls}
        machine={{ id: 'workstation', name: 'Workstation', form: 'lite', online: true }}
        hidden={false}
        onHiddenChange={onHiddenChange}
        onChoose={onChoose}
        onBack={onBack}
        {...over}
      />,
    ),
  );
  await settle();
}

const q = <T extends HTMLElement = HTMLElement>(sel: string) => host.querySelector<T>(sel);
const rows = () => [...host.querySelectorAll<HTMLElement>('[role="option"]')];
const names = () => rows().map((row) => row.dataset.name);
const row = (name: string) => {
  const found = rows().find((one) => one.dataset.name === name);
  if (!found) throw new Error(`no row ${name} in ${names().join(', ')}`);
  return found;
};
const button = (name: string) => {
  const found = [...host.querySelectorAll('button')].find(
    (one) => (one.getAttribute('aria-label') ?? one.textContent) === name,
  );
  if (!found) throw new Error(`no button ${name}`);
  return found;
};
const selected = () => rows().find((one) => one.getAttribute('aria-selected') === 'true');
const footer = () => q('.fb__chosen')?.textContent?.replaceAll('\u200e', '');
const notice = () => q('.fb-notice')?.textContent;
const listsOf = (fake: FakeMachine) =>
  fake.asked.filter((one) => one.call === 'list').map((one) => (one.q as { path: string }).path);

/** What a real mouse does: focus moves on press, and only then does the click arrive. */
async function click(target: HTMLElement, pointerType = 'mouse', detail = 1) {
  await act(async () => {
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    if (target.dispatchEvent(down)) {
      const focusable = target.closest<HTMLElement>('button:not(:disabled), input, [tabindex]');
      if (focusable) focusable.focus();
      else (document.activeElement as HTMLElement | null)?.blur();
    }
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, detail });
    Object.defineProperty(event, 'pointerType', { value: pointerType });
    target.dispatchEvent(event);
  });
  await settle();
}
async function doubleClick(target: HTMLElement) {
  await click(target);
  await click(target, 'mouse', 2);
  await act(async () => {
    target.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
  });
  await settle();
}
/** Sent to the page, so it lands wherever focus really is. */
async function press(key: string, init: KeyboardEventInit = {}) {
  await act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
    );
  });
  await settle();
}
async function type(value: string) {
  const input = document.activeElement as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('ResizeObserver', StubResizeObserver);
  shell.desktop = false;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('opening', () => {
  it('opens at the last folder used on that machine', async () => {
    const fake = createFakeMachine();
    await show(fake);
    expect(listsOf(fake)).toEqual([WORK]);
    expect(names()).toContain('shop');
    expect(footer()).toBe(WORK);
  });

  it('opens Home when no folder was used there', async () => {
    const fake = createFakeMachine({ last: null });
    await show(fake);
    expect(footer()).toBe('/home/alex');
  });

  it('opens Home and says so when the last folder is gone', async () => {
    const fake = createFakeMachine({ last: '/home/alex/old' });
    await show(fake);
    expect(footer()).toBe('/home/alex');
    expect(notice()).toBe('old is gone');
  });

  /** A Windows machine whose word on the last folder comes too late, `late` times in a row. */
  function slowToRecall(late: number) {
    const home = 'C:\\Users\\alex';
    const last = `${home}\\work`;
    const fake = createFakeMachine();
    let asked = 0;
    fake.calls.recent = async () =>
      asked++ < late
        ? { ok: false, error: 'timeout' }
        : { ok: true, value: { last, recent: [last] } };
    fake.calls.list = async ({ path }) => ({
      ok: true,
      value: {
        path: path ?? home,
        parent: 'C:\\Users',
        home,
        roots: ['C:\\'],
        entries: [],
        truncated: false,
      },
    });
    return { fake, home, last };
  }

  it('a late answer about the last folder is asked for again, not taken for Home', async () => {
    const { fake, last } = slowToRecall(1);
    await show(fake);
    expect(footer()).toBe(last);
    expect(notice()).toBeUndefined();
  });

  it('when it stays late, Home opens, says so, and can try again', async () => {
    const { fake, home, last } = slowToRecall(2);
    await show(fake);
    expect(footer()).toBe(home);
    expect(notice()).toBe('Your last folder didn’t openTry again');
    await click(button('Try again'));
    expect(footer()).toBe(last);
    expect(notice()).toBeUndefined();
  });

  it('shows skeleton rows until the first names arrive', async () => {
    const fake = createFakeMachine();
    const release = fake.hold('list');
    await show(fake);
    expect(q('.fb-skeleton')).not.toBeNull();
    release();
    await settle();
    expect(q('.fb-skeleton')).toBeNull();
    expect(names()).toContain('shop');
  });

  it('an empty folder says so and can still be chosen', async () => {
    const fake = createFakeMachine({ last: `${WORK}/notes` });
    await show(fake);
    expect(host.textContent).toContain('No folders here');
    await click(button('Choose'));
    expect(onChoose).toHaveBeenCalledWith(`${WORK}/notes`);
  });
});

describe('pointer', () => {
  it('click selects, double-click opens', async () => {
    const fake = createFakeMachine();
    await show(fake);
    await click(row('shop'));
    expect(selected()?.dataset.name).toBe('shop');
    expect(footer()).toBe(`${WORK}/shop`);
    expect(listsOf(fake)).toEqual([WORK]);
    await doubleClick(row('shop'));
    expect(listsOf(fake)).toEqual([WORK, `${WORK}/shop`]);
    expect(names()).toEqual(['src', 'test']);
    expect(selected()).toBeUndefined();
  });

  it('a tap opens, and the button chooses the open folder', async () => {
    const fake = createFakeMachine();
    await show(fake);
    await click(row('shop'), 'touch');
    expect(names()).toEqual(['src', 'test']);
    await click(button('Choose'));
    expect(onChoose).toHaveBeenCalledWith(`${WORK}/shop`);
  });

  it('the button chooses the selected folder', async () => {
    await show(createFakeMachine());
    await click(row('api'));
    await click(button('Choose'));
    expect(onChoose).toHaveBeenCalledWith(`${WORK}/api`);
  });

  it('the path and the places open what they name', async () => {
    const fake = createFakeMachine();
    await show(fake);
    await click(button('Home'));
    expect(footer()).toBe('/home/alex');
    await click(button('This machine'));
    expect(footer()).toBe('/');
    await click(button('shop'));
    expect(footer()).toBe(`${WORK}/shop`);
    await click(button('work'));
    expect(footer()).toBe(WORK);
  });
});

describe('keyboard', () => {
  it('Backspace goes up after a mouse click', async () => {
    await show(createFakeMachine());
    await click(row('shop'));
    await press('Backspace');
    expect(footer()).toBe('/home/alex');
  });

  it.each([
    ['the up button', () => button('Go up')],
    ['a place', () => button('Home')],
    ['the hidden folders icon', () => button('Show hidden folders')],
    ['the footer', () => q('.fb__foot') as HTMLElement],
    ['the title', () => q('.fb__title') as HTMLElement],
  ])('keys still work after clicking %s', async (_, target) => {
    await show(createFakeMachine());
    await click(target());
    await press('ArrowDown');
    const first = selected();
    expect(first).toBeDefined();
    await press('ArrowDown');
    expect(selected()).not.toBe(first);
    await press('Backspace');
    expect(host.contains(document.activeElement)).toBe(true);
  });

  it('focuses the picker before the first folder request', async () => {
    const fake = createFakeMachine();
    const recent = fake.calls.recent;
    let focused: Element | null = null;
    await show(fake, {
      calls: {
        ...fake.calls,
        recent() {
          focused = document.activeElement;
          return recent();
        },
      },
    });
    expect(focused).toBe(q('[role="listbox"]'));
  });

  it.each([
    ['/', '/'],
    ['~', '~'],
    ['l', ''],
  ])('accepts %s and submits a path while the first list is loading', async (key, initial) => {
    const fake = createFakeMachine();
    const release = fake.hold('list');
    shell.desktop = key === 'l';
    await show(fake);
    expect(names()).toEqual([]);
    await press(key, { ctrlKey: key === 'l' });
    const field = q<HTMLInputElement>('input[aria-label="Folder path"]');
    expect(field?.value).toBe(initial);
    expect(document.activeElement).toBe(field);
    await type(`${WORK}/shop`);
    await press('Enter');
    expect(listsOf(fake)).toEqual([WORK, `${WORK}/shop`]);
    release();
    await settle();
    expect(footer()).toBe(`${WORK}/shop`);
  });

  it('keys still work while a folder is loading', async () => {
    const fake = createFakeMachine();
    await show(fake);
    const release = fake.hold('list');
    await doubleClick(row('shop'));
    expect(names()).toContain('api');
    await press('Backspace');
    release();
    await settle();
    expect(footer()).toBe('/home/alex');
  });

  it('arrows move, Enter and Right open, Left goes up', async () => {
    await show(createFakeMachine());
    await press('ArrowDown');
    expect(selected()?.dataset.name).toBe('api');
    await press('End');
    expect(selected()?.dataset.name).toBe('shop-old');
    await press('Home');
    await press('Enter');
    expect(footer()).toBe(`${WORK}/api`);
    await press('ArrowLeft');
    expect(footer()).toBe(WORK);
    await press('ArrowDown');
    expect(selected()?.dataset.name).toBe('api');
    await press('ArrowRight');
    expect(footer()).toBe(`${WORK}/api`);
  });

  it('typing finds a folder', async () => {
    await show(createFakeMachine());
    for (const key of 'shop-o') await press(key);
    expect(selected()?.dataset.name).toBe('shop-old');
    await pass(1000);
    await press('d');
    expect(selected()?.dataset.name).toBe('docs-site');
  });

  it('in a browser, `/`, `~` or the edit icon opens the path as text; Ctrl/Cmd+L does it in Desktop', async () => {
    await show(createFakeMachine());
    const field = () => q<HTMLInputElement>('input[aria-label="Folder path"]');
    for (const key of ['/', '~']) {
      await press(key);
      expect(field()?.value).toBe(key);
      expect(document.activeElement).toBe(field());
      await press('Escape');
      expect(field()).toBeNull();
    }
    await press('l', { ctrlKey: true });
    expect(field()).toBeNull();
    await click(button('Edit path'));
    expect(field()?.value).toBe(WORK);
    // The only way to submit on a touch keyboard, so its key has to say so.
    expect(field()?.getAttribute('enterkeyhint')).toBe('go');
    await type(`${WORK}/shop`);
    await press('Enter');
    expect(footer()).toBe(`${WORK}/shop`);
    expect(field()).toBeNull();

    shell.desktop = true;
    await press('l', { ctrlKey: true });
    expect(field()?.value).toBe(`${WORK}/shop`);
    await press('Escape');
    await press('l', { metaKey: true });
    expect(field()).not.toBeNull();
  });

  it('Escape leaves the path field first; the dialog keeps its own Escape', async () => {
    await show(createFakeMachine());
    await press('/');
    await press('Escape');
    expect(onBack).not.toHaveBeenCalled();
    await press('ArrowDown');
    expect(selected()?.dataset.name).toBe('api');
  });
});

describe('failures', () => {
  it.each([
    ['denied', 'You don’t have permission to open shop', false],
    ['blocked', 'Conduit doesn’t share shop', false],
    ['not-found', 'shop is gone', false],
    ['not-a-folder', 'shop isn’t a folder', false],
    ['timeout', 'shop didn’t open', true],
  ] as const)('after a failure the last list and path stay: %s', async (error, text, again) => {
    const fake = createFakeMachine();
    await show(fake);
    fake.failAt.set(`${WORK}/shop`, error);
    await doubleClick(row('shop'));
    expect(notice()).toBe(again ? `${text}Try again` : text);
    expect(names()).toContain('api');
    expect(names().includes('shop')).toBe(error !== 'not-found');
    expect(footer()?.startsWith(WORK)).toBe(true);
    expect(button('Choose').disabled).toBe(false);
    await press('Backspace');
    expect(footer()).toBe('/home/alex');
    expect(notice()).toBeUndefined();
  });

  it('Try again opens the folder that timed out', async () => {
    const fake = createFakeMachine();
    await show(fake);
    fake.failAt.set(`${WORK}/shop`, 'timeout');
    await doubleClick(row('shop'));
    fake.failAt.clear();
    await click(button('Try again'));
    expect(footer()).toBe(`${WORK}/shop`);
    await press('ArrowDown');
    expect(selected()?.dataset.name).toBe('src');
  });

  it('offline dims and recovers without a click', async () => {
    const fake = createFakeMachine();
    await show(fake);
    fake.fail = 'offline';
    await doubleClick(row('shop'));
    expect(notice()).toBe('Workstation is offline');
    expect(q('.fb--offline')).not.toBeNull();
    expect(names()).toContain('api');
    expect(button('Choose').disabled).toBe(true);
    fake.fail = null;
    await pass(5000);
    expect(notice()).toBeUndefined();
    expect(q('.fb--offline')).toBeNull();
    expect(footer()?.startsWith(WORK)).toBe(true);
    expect(button('Choose').disabled).toBe(false);
  });

  it('a machine that answers late once it is back is asked again', async () => {
    const fake = createFakeMachine();
    await show(fake);
    const away = { id: 'workstation', name: 'Workstation', form: 'lite', online: false } as const;
    await show(fake, { machine: away });
    const list = fake.calls.list;
    let late = 2;
    fake.calls.list = async (asked) => (late-- > 0 ? { ok: false, error: 'timeout' } : list(asked));
    await show(fake);
    await pass(0);
    expect(late).toBeLessThan(0);
    expect(notice()).toBeUndefined();
    expect(button('Choose').disabled).toBe(false);
  });

  it('a machine offline from the start opens by itself when it returns', async () => {
    const fake = createFakeMachine();
    fake.fail = 'offline';
    await show(fake);
    expect(notice()).toBe('Workstation is offline');
    fake.fail = null;
    await pass(5000);
    expect(footer()).toBe(WORK);
    expect(host.textContent).toContain('infra');
  });

  it('follows the directory: gone at once, back at once', async () => {
    const fake = createFakeMachine();
    await show(fake);
    await show(fake, {
      machine: { id: 'workstation', name: 'Workstation', form: 'lite', online: false },
    });
    expect(notice()).toBe('Workstation is offline');
    await show(fake);
    expect(notice()).toBeUndefined();
  });

  it('refused folders are disabled, say why, and never ask the machine', async () => {
    const fake = createFakeMachine({ locked: { payroll: 'denied', '.ssh': 'blocked' } });
    await show(fake, { hidden: true });
    expect(row('payroll').getAttribute('aria-disabled')).toBe('true');
    expect(row('payroll').title).toBe('You don’t have permission to open payroll');
    expect(row('.ssh').title).toBe('Conduit doesn’t share .ssh');
    await doubleClick(row('.ssh'));
    expect(notice()).toBe('Conduit doesn’t share .ssh');
    expect(listsOf(fake)).toEqual([WORK]);
    await click(button('Choose'));
    expect(onChoose).toHaveBeenCalledWith(WORK);
  });
});

describe('details', () => {
  it('a folder the details find shut is locked, and can no longer be chosen', async () => {
    const fake = createFakeMachine({ unreadable: ['shop'] });
    const release = fake.hold('details');
    await show(fake);
    await pass(200);
    await click(row('shop'));
    expect(footer()).toBe(`${WORK}/shop`);
    release();
    await settle();
    expect(row('shop').getAttribute('aria-disabled')).toBe('true');
    expect(row('shop').title).toBe('You don’t have permission to open shop');
    expect(footer()).toBe(WORK);
  });

  it('details arriving later never move a row', async () => {
    const fake = createFakeMachine();
    const release = fake.hold('details');
    await show(fake);
    await pass(200);
    const before = rows();
    const shape = () => rows().map((one) => [one.dataset.name, one.children.length]);
    const was = shape();
    expect(host.textContent).not.toContain('checkout-steps');
    release();
    await settle();
    expect(host.textContent).toContain('checkout-steps');
    expect(rows()).toEqual(before);
    expect(shape()).toEqual(was);
  });

  it('asks for at most 64 at a time and only for rows near the view', async () => {
    const fake = createFakeMachine({ many: 5000 });
    await show(fake);
    await pass(200);
    const asked = fake.asked.filter((one) => one.call === 'details');
    expect(asked.length).toBeGreaterThan(0);
    for (const one of asked)
      expect((one.q as { paths: string[] }).paths.length).toBeLessThanOrEqual(64);
    expect(rows().length).toBeLessThan(100);
    expect(rows()[0].getAttribute('aria-setsize')).toBe('5000');
  });
});

describe('header icons', () => {
  it('search finds below this folder, cancels the search before it, and closes with Escape', async () => {
    const fake = createFakeMachine({ last: '/home/alex' });
    await show(fake);
    await click(button('Search below this folder'));
    const release = fake.hold('search');
    await type('sho');
    await pass(400);
    await type('shop-');
    await pass(400);
    release();
    await settle();
    const searches = fake.asked.filter((one) => one.call === 'search');
    const first = (searches[0].q as { id: string }).id;
    expect(fake.asked).toContainEqual({ call: 'cancelSearch', q: { id: first } });
    expect(names()).toEqual(['shop-images', 'shop-old']);
    await press('ArrowDown');
    expect(footer()).toBe(`${WORK}/shop-images`);
    await press('Escape');
    expect(names()).toContain('downloads');
    await press('ArrowDown');
    expect(selected()).toBeDefined();
  });

  it('says when nothing matches', async () => {
    await show(createFakeMachine());
    await click(button('Search below this folder'));
    await type('zzz');
    await pass(400);
    expect(host.textContent).toContain('Nothing matches');
  });

  it('new folder is made here and selected', async () => {
    const fake = createFakeMachine();
    await show(fake);
    await click(button('New folder'));
    await type('fresh');
    await press('Enter');
    expect(fake.asked).toContainEqual({ call: 'create', q: { parent: WORK, name: 'fresh' } });
    expect(selected()?.dataset.name).toBe('fresh');
    await press('ArrowUp');
    expect(selected()?.dataset.name).toBe('docs-site');
  });

  it('a new folder the list leaves out is still the one chosen', async () => {
    await show(createFakeMachine());
    await click(button('New folder'));
    await type('.fresh');
    await press('Enter');
    expect(selected()?.dataset.name).toBe('.fresh');
    await click(button('Choose'));
    expect(onChoose).toHaveBeenCalledExactlyOnceWith(`${WORK}/.fresh`);
  });

  it.each([
    ['shop', 'shop already exists'],
    ['a/b', '“a/b” can’t be a folder name'],
  ])('a refused name %s keeps what was typed', async (name, text) => {
    await show(createFakeMachine());
    await click(button('New folder'));
    await type(name);
    await press('Enter');
    expect(notice()).toBe(text);
    expect(q<HTMLInputElement>('input[aria-label="New folder name"]')?.value).toBe(name);
  });

  it('hidden folders are the person’s setting', async () => {
    const fake = createFakeMachine();
    await show(fake);
    expect(button('Show hidden folders').getAttribute('aria-pressed')).toBe('false');
    await click(button('Show hidden folders'));
    expect(onHiddenChange).toHaveBeenCalledWith(true);
    await show(fake, { hidden: true });
    expect(fake.asked.at(-1)?.call === 'details' || listsOf(fake).length === 2).toBe(true);
    expect(names()).toContain('.config');
  });
});

it('takes no choice while busy, and keeps the focus on the button that says so', async () => {
  const fake = createFakeMachine();
  await show(fake);
  await click(row('notes'));
  await click(button('Choose'));
  expect(onChoose).toHaveBeenCalledOnce();
  await show(fake, { busy: true });
  await click(button('Choose'));
  expect(onChoose).toHaveBeenCalledOnce();
  expect(button('Choose').getAttribute('aria-disabled')).toBe('true');
  expect(document.activeElement).toBe(button('Choose'));
});

it('Back and Cancel leave without choosing', async () => {
  await show(createFakeMachine());
  await click(button('Back'));
  await click(button('Cancel'));
  expect(onBack).toHaveBeenCalledTimes(2);
  expect(onChoose).not.toHaveBeenCalled();
});

describe('replies that come late', () => {
  const release = (held: (() => void)[], i: number) =>
    act(async () => {
      held[i]();
      await vi.advanceTimersByTimeAsync(0);
    });

  it('an older list never replaces a newer one', async () => {
    const fake = createFakeMachine();
    await show(fake);
    const held = fake.queue('list');
    await doubleClick(row('shop'));
    await click(button('Home'));
    await release(held, 1);
    expect(names()).toContain('downloads');
    await release(held, 0);
    expect(names()).toContain('downloads');
  });

  it('an older search never replaces a newer one', async () => {
    const fake = createFakeMachine({ last: '/home/alex' });
    await show(fake);
    await click(button('Search below this folder'));
    const held = fake.queue('search');
    await type('sho');
    await pass(400);
    await type('shop-');
    await pass(400);
    await release(held, 1);
    await release(held, 0);
    expect(names()).toEqual(['shop-images', 'shop-old']);
  });

  it('a new folder made after leaving stays where it was made', async () => {
    const fake = createFakeMachine();
    await show(fake);
    const held = fake.queue('create');
    await click(button('New folder'));
    await type('fresh');
    await press('Enter');
    await click(button('Home'));
    await release(held, 0);
    expect(names()).toContain('downloads');
    expect(selected()).toBeUndefined();
    expect(q('.fb__main')?.getAttribute('aria-busy')).toBe('false');
  });

  it('Enter twice makes one folder', async () => {
    const fake = createFakeMachine();
    await show(fake);
    const held = fake.queue('create');
    await click(button('New folder'));
    await type('fresh');
    await press('Enter');
    await press('Enter');
    await release(held, 0);
    expect(fake.asked.filter((one) => one.call === 'create')).toHaveLength(1);
    expect(notice()).toBeUndefined();
    expect(selected()?.dataset.name).toBe('fresh');
  });

  it('a slow folder keeps what was typed since', async () => {
    const fake = createFakeMachine();
    await show(fake);
    const held = fake.queue('list');
    await doubleClick(row('shop'));
    await click(button('New folder'));
    await type('fresh');
    await release(held, 0);
    expect(names()).toEqual(['src', 'test']);
    const input = q<HTMLInputElement>('input[aria-label="New folder name"]');
    expect(input?.value).toBe('fresh');
    expect(document.activeElement).toBe(input);
  });

  it('opening a match closes the search it came from', async () => {
    await show(createFakeMachine());
    await click(button('Search below this folder'));
    await type('shop-');
    await pass(400);
    await doubleClick(row('shop-old'));
    expect(q('input')).toBeNull();
  });

  it('a running search shows that it runs, not the unfiltered folder', async () => {
    const fake = createFakeMachine();
    await show(fake);
    await click(button('Search below this folder'));
    const held = fake.queue('search');
    await type('shop-');
    await pass(400);
    expect(q('.fb__main')?.getAttribute('aria-busy')).toBe('true');
    expect(names()).toEqual([]);
    expect(q('.fb-skeleton')).not.toBeNull();
    expect(host.textContent).not.toContain('Nothing matches');
    await release(held, 0);
    expect(q('.fb__main')?.getAttribute('aria-busy')).toBe('false');
    expect(names()).toEqual(['shop-images', 'shop-old']);
  });
});
