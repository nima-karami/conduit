// @vitest-environment jsdom
import { ChannelClosed } from '@conduit/protocol/network/channel';
import type { FindHit, FindReply, FindRequest } from '@conduit/workspace/contracts/find';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommandPalette, type PaletteEntry, type PaletteSearch } from './command-palette';

const BENCH = '11111111-1111-4111-8111-111111111111';

let root: Root;
let asked: {
  machine: string | null;
  request: FindRequest;
  answer: (reply: Partial<FindReply>) => Promise<void>;
  fail: (error: Error) => Promise<void>;
}[];
const closed = vi.fn();
const openFile = vi.fn<PaletteSearch['openFile']>();
const openTerminal = vi.fn<PaletteSearch['openTerminal']>();
const openInFiles = vi.fn<PaletteSearch['openInFiles']>();

const search = (extra: Partial<PaletteSearch> = {}): PaletteSearch => ({
  machines: [
    { id: null, name: 'This computer', online: true },
    { id: BENCH, name: 'Build bench', online: true },
  ],
  agent: 's1',
  find: (machine, request) =>
    new Promise<FindReply>((resolve, reject) => {
      asked.push({
        machine,
        request,
        answer: (reply) => act(async () => resolve({ hits: [], skipped: 0, ...reply })),
        fail: (error) => act(async () => reject(error)),
      });
    }),
  openFile,
  openTerminal,
  openInFiles,
  ...extra,
});

const agent = (title: string): PaletteEntry => ({
  id: title,
  title,
  group: 'Sessions',
  session: title,
  machine: null,
  run: vi.fn(),
});
const command: PaletteEntry = {
  id: 'wrap',
  title: 'Payment wrap',
  group: 'Commands',
  run: vi.fn(),
};

const textHit = (text: string): FindHit => ({
  kind: 'text',
  session: 's1',
  root: '/w',
  path: '/w/a.ts',
  rel: 'a.ts',
  line: 4,
  column: 3,
  text,
  at: [0, 2],
});
const terminalHit = (session: string, text: string): FindHit => ({
  kind: 'terminal',
  session,
  sameBelow: 1,
  text,
  at: [0, 2],
});

const show = (initialQuery = '', extra: Partial<PaletteSearch> = {}, items = [agent('Payment')]) =>
  act(async () =>
    root.render(
      <CommandPalette
        items={items}
        commandItems={[command]}
        initialQuery={initialQuery}
        search={search(extra)}
        onClose={closed}
      />,
    ),
  );

const input = () => document.querySelector<HTMLInputElement>('.palette__input') as HTMLInputElement;
const type = (value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input(), value);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
const key = (name: string, held: KeyboardEventInit = {}) =>
  act(async () => {
    input().dispatchEvent(
      new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...held }),
    );
  });
const wait = (ms: number) => act(async () => vi.advanceTimersByTime(ms));
const chips = () => [...document.querySelectorAll('.palette__chip')].map((c) => c.textContent);
const selected = () => document.querySelector('[role="option"][aria-selected="true"]')?.textContent;
const options = () => [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent);
const button = (name: string) =>
  document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);

beforeAll(() => {
  Object.assign(globalThis, {
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  });
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  localStorage.clear();
  asked = [];
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('the search bar', () => {
  it('turns signs into chips, which Backspace takes away one at a time', async () => {
    await show();
    await type('~');
    await type('#');
    expect(chips()).toEqual(['This computer', 'Text in files']);
    expect(input().value).toBe('');
    await key('Backspace');
    expect(chips()).toEqual(['This computer']);
    await key('Backspace');
    expect(chips()).toEqual([]);
  });

  it('is a combobox that names its selected option', async () => {
    await show();
    expect(input().getAttribute('role')).toBe('combobox');
    const list = document.getElementById(input().getAttribute('aria-controls') ?? '');
    expect(list?.getAttribute('role')).toBe('listbox');
    await key('ArrowDown');
    const active = document.getElementById(input().getAttribute('aria-activedescendant') ?? '');
    expect(active?.getAttribute('aria-selected')).toBe('true');
    expect(active?.textContent).toBe('Files/');
  });

  it('goes to the next group with Tab and back with Shift+Tab', async () => {
    await show('pay');
    expect(selected()).toContain('Payment');
    await key('Tab');
    expect(selected()).toContain('Payment wrap');
    await key('Tab', { shiftKey: true });
    expect(selected()).toContain('Payment');
    expect(selected()).not.toContain('wrap');
  });

  it('holds the selected row, in place on screen, when rows arrive above it', async () => {
    const top = vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return [...document.querySelectorAll('[role="option"]')].indexOf(this) * 34;
    });
    await show('pay', {}, []);
    const list = document.querySelector('.palette__list') as HTMLElement;
    Object.defineProperty(list, 'scrollTop', { value: 0, writable: true });
    await act(async () => {
      document
        .querySelector('[role="option"]')
        ?.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    });
    expect(selected()).toContain('Payment wrap');
    await show('pay', {}, [agent('Payment')]);
    expect(options()[0]).toContain('Payment');
    expect(selected()).toContain('Payment wrap');
    expect(list.scrollTop).toBe(34);
    top.mockRestore();
  });

  it('selects the first row, whichever that is by now, until one is chosen', async () => {
    const top = vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return [...document.querySelectorAll('[role="option"]')].indexOf(this) * 34;
    });
    const intoView = vi.spyOn(Element.prototype, 'scrollIntoView');
    await show('pay', {}, []);
    const list = document.querySelector('.palette__list') as HTMLElement;
    Object.defineProperty(list, 'scrollTop', { value: 0, writable: true });
    await show('pay', {}, [agent('Payment')]);
    expect(selected()).toBe(options()[0]);
    expect(selected()).not.toContain('wrap');
    expect(list.scrollTop).toBe(0);
    expect(intoView).not.toHaveBeenCalled();
    top.mockRestore();
    intoView.mockRestore();
  });

  it('opens the better file name that arrived after a weaker one', async () => {
    const named = (rel: string, score: number): FindHit => ({
      kind: 'files',
      session: 's1',
      root: '/w',
      path: `/w/${rel}`,
      rel,
      score,
    });
    await show('~/app');
    await wait(120);
    await asked[0]?.answer({ hits: [named('weak.ts', 1)] });
    await asked[1]?.answer({ hits: [named('app.ts', 9)], end: 'all' });
    await key('Enter');
    expect(openFile).toHaveBeenCalledWith(expect.objectContaining({ rel: 'app.ts' }), false);
  });

  it.each([
    ['at once', 0],
    ['after the old rows would be gone', 200],
  ])('holds Enter pressed %s, before there is any row', async (_, ms) => {
    await show();
    await type('#');
    await type('ab');
    await wait(ms);
    await key('Enter');
    await wait(120);
    expect(openFile).not.toHaveBeenCalled();
    await asked[0]?.answer({ hits: [textHit('ab one'), textHit('ab two')], end: 'all' });
    expect(openFile).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ text: 'ab one' }),
      false,
    );
    expect(closed).toHaveBeenCalledOnce();
  });

  it('opens nothing and stays for a held Enter when nothing is found', async () => {
    await show('#ab');
    await key('Enter');
    await wait(120);
    await asked[0]?.answer({ end: 'all' });
    expect(openFile).not.toHaveBeenCalled();
    expect(closed).not.toHaveBeenCalled();
    expect([chips(), input().value]).toEqual([['Text in files'], 'ab']);
  });

  it('forgets a held Enter when the words change before there is any row', async () => {
    await show('#ab');
    await key('Enter');
    await type('abc');
    await wait(120);
    await asked[0]?.answer({ hits: [textHit('abc')], end: 'all' });
    expect(openFile).not.toHaveBeenCalled();
    expect(closed).not.toHaveBeenCalled();
  });

  it('clears with the first Escape and closes with the second', async () => {
    await show('>wrap');
    const pressEscape = () =>
      act(async () => {
        document.body.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        );
      });
    await pressEscape();
    expect([chips(), input().value, closed.mock.calls.length]).toEqual([[], '', 0]);
    await pressEscape();
    expect(closed).toHaveBeenCalledOnce();
  });

  it('asks for text with the toggles that are pressed, and hands both to Files', async () => {
    await show('#ab');
    await act(async () => button('Match case')?.click());
    expect(button('Match case')?.getAttribute('aria-pressed')).toBe('true');
    await wait(120);
    expect(asked[0]?.request).toMatchObject({
      query: { kind: 'text', term: 'ab', session: 's1', matchCase: true },
    });
    await asked[0]?.answer({ hits: [textHit('ab here')], end: 'limit' });
    const more = [...document.querySelectorAll<HTMLElement>('[role="option"]')].at(-1);
    await act(async () => more?.click());
    expect(openInFiles).toHaveBeenCalledWith('ab', {
      matchCase: true,
      wholeWord: false,
      regex: false,
    });
  });

  it('offers match case alone for terminals, and opens a line with the words', async () => {
    await show('$ab');
    expect(button('Whole word')).toBeNull();
    await wait(250);
    await asked[0]?.answer({ hits: [terminalHit('s1', 'ab failed')], end: 'all' });
    await key('Enter');
    expect(openTerminal).toHaveBeenCalledWith(expect.objectContaining({ text: 'ab failed' }), {
      term: 'ab',
      matchCase: false,
    });
    expect(closed).toHaveBeenCalledOnce();
  });

  it('opens behind with Ctrl+Enter and stays', async () => {
    await show('#ab');
    await wait(120);
    await asked[0]?.answer({ hits: [textHit('ab here')], end: 'all' });
    await key('Enter', { ctrlKey: true });
    expect(openFile).toHaveBeenCalledWith(expect.objectContaining({ column: 3 }), true);
    expect(closed).not.toHaveBeenCalled();
  });

  it('keeps the selected row selected when rows arrive above it', async () => {
    await show('$ab', { machines: [{ id: null, name: 'This computer', online: true }] });
    await wait(120);
    await asked[0]?.answer({ hits: [terminalHit('s1', 'ab one'), terminalHit('s2', 'ab two')] });
    await key('ArrowDown');
    expect(selected()).toBe('ab two');
    await asked[1]?.answer({ hits: [terminalHit('s1', 'ab three')], end: 'all' });
    expect(options()).toEqual(['ab one', 'ab three', 'ab two']);
    expect(selected()).toBe('ab two');
  });

  it('says on the field that an expression is not valid', async () => {
    await show('#a(');
    await act(async () => button('Regular expression')?.click());
    await wait(120);
    await asked[0]?.answer({ end: 'invalid' });
    expect(input().getAttribute('aria-invalid')).toBe('true');
    const said = document.getElementById(input().getAttribute('aria-describedby') ?? '');
    expect(said?.textContent).toBe('Not a valid expression');
  });

  it('turns the options of a search on from the keyboard', async () => {
    await show('#ab');
    await key('c', { code: 'KeyC', altKey: true });
    await key('r', { code: 'KeyR', altKey: true });
    await wait(120);
    expect(asked.at(-1)?.request).toMatchObject({
      query: { matchCase: true, wholeWord: false, regex: true },
    });
    await key('w', { code: 'KeyW' });
    expect(button('Whole word')?.getAttribute('aria-pressed')).toBe('false');
  });

  it('waits under water while there is nothing to show', async () => {
    await show('#ab');
    await wait(150);
    expect(document.querySelector('.still-water[aria-busy="true"]')).not.toBeNull();
    await asked[0]?.answer({ end: 'all' });
    expect(document.querySelector('.still-water')).toBeNull();
    expect(document.querySelector('.palette__empty')?.textContent).toBe('No match');
  });

  it('picks another machine from the chip', async () => {
    await show('~/app');
    await act(async () => button('Machine: This computer')?.click());
    expect(options()).toEqual(['This computer', 'Build bench']);
    const bench = [...document.querySelectorAll<HTMLElement>('[role="option"]')][1];
    await act(async () => bench?.click());
    await wait(120);
    expect(chips()).toEqual(['Build bench', 'Files']);
    expect(asked.at(-1)?.machine).toBe(BENCH);
  });

  it('asks which machine where none is meant', async () => {
    await show('~/app', {
      agent: undefined,
      machines: [{ id: BENCH, name: 'Build bench', online: true }],
    });
    await wait(300);
    expect(options()).toEqual(['Build bench']);
    expect(asked).toEqual([]);
  });

  it('holds Enter on a row of the words before until the answer comes', async () => {
    await show('$ab');
    await wait(250);
    await asked[0]?.answer({ hits: [terminalHit('s1', 'ab old')], end: 'all' });
    await asked[1]?.answer({ end: 'all' });
    await type('abc');
    expect(selected()).toBe('ab old');
    await key('Enter');
    await wait(100);
    expect([openTerminal.mock.calls.length, closed.mock.calls.length]).toEqual([0, 0]);
    await wait(200);
    await asked.at(-2)?.answer({ hits: [terminalHit('s1', 'abc new')], end: 'all' });
    expect(openTerminal).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ text: 'abc new' }),
      { term: 'abc', matchCase: false },
    );
    expect(closed).toHaveBeenCalledOnce();
  });

  it('opens nothing for Enter when the words change again before the answer', async () => {
    await show('#ab');
    await wait(120);
    await asked[0]?.answer({ hits: [textHit('ab old')], end: 'all' });
    await type('abc');
    await key('Enter', { ctrlKey: true });
    await type('abcd');
    await wait(120);
    await asked.at(-1)?.answer({ hits: [textHit('abcd')], end: 'all' });
    expect(openFile).not.toHaveBeenCalled();
    expect(closed).not.toHaveBeenCalled();
  });

  it('opens a clicked row of the words before with the words it was found with', async () => {
    await show('$ab');
    await wait(250);
    await asked[0]?.answer({ hits: [terminalHit('s1', 'ab old')], end: 'all' });
    await asked[1]?.answer({ end: 'all' });
    await type('abc');
    await act(async () => document.querySelector<HTMLElement>('[role="option"]')?.click());
    expect(openTerminal).toHaveBeenCalledWith(expect.objectContaining({ text: 'ab old' }), {
      term: 'ab',
      matchCase: false,
    });
  });

  const fileHit = (session: string, root: string): FindHit => ({
    kind: 'files',
    session,
    root,
    path: `${root}/app.ts`,
    rel: 'app.ts',
    score: 1,
  });

  it.each([
    ['its own folder', '/w', 's1'],
    ['a folder of another agent', '/other', 's2'],
  ])('opens a file of %s in the right agent', async (_, root, session) => {
    await show('~/app', { folders: ['/w'] });
    await wait(120);
    await asked[0]?.answer({ hits: [fileHit('s2', root)], end: 'all' });
    await key('Enter');
    expect(openFile).toHaveBeenCalledWith(expect.objectContaining({ session }), false);
  });

  it('opens a file of another machine there, though the path is the same', async () => {
    await show('~/app', { folders: ['/w'] });
    await act(async () => button('Machine: This computer')?.click());
    await act(async () =>
      [...document.querySelectorAll<HTMLElement>('[role="option"]')][1]?.click(),
    );
    await wait(120);
    await asked.at(-1)?.answer({ hits: [fileHit('s2', '/w')], end: 'all' });
    await key('Enter');
    expect(openFile).toHaveBeenCalledWith(
      expect.objectContaining({ session: `machine:${BENCH}:s2` }),
      false,
    );
  });

  const notes = () => [...document.querySelectorAll('.palette__note')].map((n) => n.textContent);
  const noMatch = () => document.querySelector('.palette__empty')?.textContent;

  it('says no match only of a machine that searched', async () => {
    await show('~#ab', { machines: [{ id: null, name: 'This computer', online: false }] });
    await wait(300);
    expect([noMatch(), asked.length]).toEqual([undefined, 0]);
    expect(document.querySelector('.palette__offline')?.textContent).toBe('This computer');
  });

  it('says in a line that not everything could be searched, when nothing was found', async () => {
    await show('#ab');
    await wait(120);
    await asked[0]?.answer({ end: 'all', skipped: 2 });
    expect([noMatch(), notes(), options()]).toEqual([
      undefined,
      ['Not everything could be searched'],
      [],
    ]);
  });

  it('says how many are shown when something was skipped', async () => {
    await show('~#ab');
    await wait(120);
    await asked[0]?.answer({ hits: [textHit('ab here')], end: 'all', skipped: 1 });
    expect(notes()).toEqual(['1 shown', 'Not everything could be searched']);
  });

  it('says that a machine could not be searched, without calling it offline', async () => {
    await show('#ab');
    await wait(120);
    await asked[0]?.fail(new ChannelClosed('invalid'));
    expect([noMatch(), notes()]).toEqual([undefined, ["Couldn't search This computer"]]);
    expect(document.querySelector('.palette__offline')).toBeNull();
  });

  it('lists the command last run first behind >', async () => {
    const commands = ['First', 'Second'].map((title) => ({
      id: title,
      title,
      group: 'Commands',
      run: vi.fn(),
    }));
    const bar = (open: number) => (
      <CommandPalette
        key={open}
        items={[]}
        commandItems={commands}
        initialQuery=">"
        search={search()}
        onClose={closed}
      />
    );
    await act(async () => root.render(bar(1)));
    expect(options()).toEqual(['First', 'Second']);
    await key('ArrowDown');
    await key('Enter');
    await act(async () => root.render(bar(2)));
    expect(options()).toEqual(['Second', 'First']);
  });

  it('stops its search when it goes', async () => {
    await show('#ab');
    await wait(120);
    await act(async () => root.render(null));
    expect(asked.map(({ request }) => request.do)).toEqual(['start', 'stop']);
  });
});
