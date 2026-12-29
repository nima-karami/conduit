// @vitest-environment jsdom
import { Terminal } from '@xterm/headless';
import type { Terminal as BrowserTerminal } from '@xterm/xterm';
import { expect, it, vi } from 'vitest';
import type { TerminalEvent } from '../host/remote-session';
import { bindTypingOverlay } from './typing-overlay';

let resized = () => {};
vi.stubGlobal(
  'ResizeObserver',
  class {
    constructor(changed: () => void) {
      resized = changed;
    }
    observe() {}
    disconnect() {}
  },
);

async function setup() {
  const term = new Terminal({ cols: 20, rows: 5, allowProposedApi: true });
  const element = document.createElement('div');
  element.innerHTML = '<div class="xterm-screen"><canvas></canvas></div>';
  const screen = element.firstElementChild as HTMLElement;
  Object.defineProperties(screen, {
    clientWidth: { value: 200, configurable: true },
    clientHeight: { value: 100, configurable: true },
  });
  let render = () => {};
  const onRender = (listener: () => void) => {
    render = listener;
    return { dispose: vi.fn() };
  };
  Object.assign(term, { element, textarea: null, onRender });
  let send: (event: TerminalEvent) => void = () => {};
  const off = vi.fn();
  const dispose = bindTypingOverlay(
    term as unknown as BrowserTerminal,
    (listener) => {
      send = listener;
      return off;
    },
    () => undefined,
  );
  const parse = (data: string) => new Promise<void>((done) => term.write(data, done));
  const write = async (data: string) => {
    await parse(data);
    render();
  };
  await write('$ ');
  let seq = 0;
  const canvas = screen.querySelector('canvas') as HTMLCanvasElement;
  return {
    term,
    screen,
    parse,
    write,
    render: () => render(),
    dispose,
    off,
    canvas,
    layer: screen.querySelector('.typing-overlay') as HTMLElement,
    type: (data: string) => send({ t: 'typing', data, seq: ++seq }),
    typed: (upTo = seq) => send({ t: 'typed', seq: upTo }),
    send,
    text: () => term.buffer.active.getLine(0)?.translateToString(true),
    async prove() {
      this.type('a');
      this.typed();
      await write('a');
    },
  };
}

it('draws a letter before the machine answers and leaves the terminal as it was', async () => {
  const t = await setup();
  await t.prove();
  t.type('b');
  expect(t.layer.hidden).toBe(false);
  expect(t.layer.textContent).toBe('b ');
  expect(t.layer.style.left).toBe('30px');
  expect(t.canvas.style.clipPath).toContain('M30 0H50V20H30Z');
  expect(t.text()).toBe('$ a');
  t.typed();
  await t.write('b');
  expect(t.layer.hidden).toBe(true);
  expect(t.canvas.style.clipPath).toBe('');
  t.dispose();
});

it.each([
  { t: 'unsent', data: 'b' },
  { t: 'refused', error: 'machine_offline' },
  { t: 'control', person: 'sam', you: false },
] as TerminalEvent[])('takes the letters back on $t', async (event) => {
  const t = await setup();
  await t.prove();
  t.type('b');
  expect(t.layer.hidden).toBe(false);
  t.send(event);
  expect(t.layer.hidden).toBe(true);
  t.dispose();
  expect(t.off).toHaveBeenCalled();
});

it('takes a wrong letter back although the program draws nothing', async () => {
  const t = await setup();
  await t.prove();
  t.type('b');
  t.typed();
  await vi.waitFor(() => expect(t.layer.hidden).toBe(true), 1000);
  t.dispose();
});

it('changes with the picture, not with a text that is not on screen yet', async () => {
  const t = await setup();
  await t.prove();
  t.type('b');
  t.typed();
  await t.parse('b');
  expect(t.layer.hidden).toBe(false);
  t.render();
  expect(t.layer.hidden).toBe(true);
  t.dispose();
});

it('stays on its row of the picture while the text already moves on', async () => {
  const t = await setup();
  await t.prove();
  await t.parse('\r\n'.repeat(8));
  t.type('b');
  expect(t.layer.style.top).toBe('0px');
  t.dispose();
});

it('takes a wrong letter back although the next key comes at that very moment', async () => {
  const t = await setup();
  await t.prove();
  t.type('b');
  t.typed();
  // Nothing else runs in between, not even a timer that is due.
  const late = performance.now() + 310;
  while (performance.now() < late);
  t.type('c');
  await vi.waitFor(() => expect(t.layer.hidden).toBe(true), 1000);
  t.dispose();
});

it('moves the letters with their cells when only the font size changes', async () => {
  const t = await setup();
  await t.prove();
  t.type('b');
  Object.defineProperties(t.screen, { clientWidth: { value: 400 }, clientHeight: { value: 200 } });
  resized();
  expect(t.layer.style.left).toBe('60px');
  expect(t.layer.style.height).toBe('40px');
  t.dispose();
});

const box = (cols: number, text = '') => {
  const rule = '─'.repeat(cols);
  return `\x1b[H\x1b[2Jstep\r\n${rule}\r\n❯ ${text}\r\n${rule}\x1b[3;${3 + text.length}H`;
};
const paint = (rows: string) => `\x1b[H\x1b[2J${rows}`;
const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** An agent's box with `a` echoed in it. `shown` has every text the layer had since then. */
async function inBox() {
  const t = await setup();
  await t.write(box(20));
  t.type('a');
  t.typed();
  await t.write('a');
  const shown: string[] = [];
  const watch = new MutationObserver(() => {
    if (!t.layer.hidden) shown.push(t.layer.textContent ?? '');
  });
  watch.observe(t.layer, { attributes: true, childList: true });
  return {
    ...t,
    shown,
    stop() {
      watch.disconnect();
      t.dispose();
    },
  };
}
const shrink = (t: Awaited<ReturnType<typeof setup>>) => t.term.resize(16, 5);

const OTHERS = [
  ['a password question', 'Password: '],
  ['a menu', 'Allow this?\r\n❯ 1. Yes\r\n  2. No\x1b[2;3H'],
  ['an empty row', 'Allow this?\r\n\r\n'],
  ['an empty field', 'Name\r\n│      │\x1b[2;3H'],
  ['a shell', '$ '],
  ['the box of another agent', `${'─'.repeat(16)}\r\n> \r\n${'─'.repeat(16)}\x1b[2;3H`],
] as const;

it.each(OTHERS)(
  'never draws what was typed while %s was there instead of the box',
  async (_, other) => {
    const t = await inBox();
    t.type('\r');
    t.typed();
    await t.write(paint(other));
    for (const key of 'hunter') t.type(key);
    t.typed();
    await later(10);
    await t.write(box(20));
    await later(200);
    await t.write(box(20));
    expect(t.shown).toEqual([]);
    t.stop();
  },
);

it.each(OTHERS)(
  'drops the letters at once when %s comes, however soon the box is back',
  async (_, other) => {
    const t = await inBox();
    t.type('b');
    await later(0);
    t.shown.length = 0;
    await t.write(paint(other));
    t.type('p');
    t.typed();
    await later(40);
    await t.write(box(20, 'a'));
    await later(200);
    await t.write(box(20, 'a'));
    expect(t.shown).toEqual([]);
    t.stop();
  },
);

it.each(OTHERS)(
  'never draws what was typed after a resize while %s was there',
  async (_, other) => {
    const t = await inBox();
    t.type('b');
    shrink(t);
    expect(t.layer.hidden).toBe(true);
    await later(0);
    t.shown.length = 0;
    t.type('c');
    await t.write(paint(other));
    for (const key of 'hunter') t.type(key);
    t.typed();
    await later(200);
    await t.write(box(16, 'a'));
    await later(200);
    await t.write(box(16, 'a'));
    expect(t.shown).toEqual([]);
    t.stop();
  },
);

it('never draws a letter without the ones that were dropped before it', async () => {
  const t = await inBox();
  t.type('b');
  shrink(t);
  await t.write(box(16, 'a'));
  t.shown.length = 0;
  t.type('c');
  await later(150);
  t.typed();
  await t.write(box(16, 'ab'));
  await later(150);
  expect(t.shown).toEqual([]);
  await t.write(box(16, 'abc'));
  t.type('d');
  expect(t.layer.textContent).toBe('d ');
  t.stop();
});

it('has the letters on the row of their box when its echo comes before the word that the machine has the key', async () => {
  const t = await inBox();
  t.type('b');
  t.type('c');
  const rule = '─'.repeat(20);
  await t.write(paint(`more\r\nstep\r\n${rule}\r\n❯ ab\r\n${rule}\x1b[4;5H`));
  expect(t.layer.hidden || t.layer.style.top === '60px').toBe(true);
  t.stop();
});

/** The machine's own picture comes in another size, as it does right after a terminal opens. */
async function repaint(t: Awaited<ReturnType<typeof setup>>, rows: string) {
  t.send({ t: 'snapshot', data: rows, cols: 16, rows: 5 } as TerminalEvent);
  shrink(t);
  await t.write(paint(rows));
}

it('takes the letters back in a shell when it is painted anew', async () => {
  const t = await setup();
  await t.prove();
  t.type('b');
  await repaint(t, '$ a');
  t.type('c');
  expect(t.layer.hidden).toBe(true);
  t.dispose();
});

it('draws letters in a shell again after one was typed during a resize', async () => {
  const t = await setup();
  await t.prove();
  shrink(t);
  t.type('b');
  await t.write('');
  t.typed();
  await t.write('b');
  t.type('c');
  t.typed();
  await t.write('c');
  t.type('d');
  expect(t.layer.textContent).toBe('d ');
  t.dispose();
});
