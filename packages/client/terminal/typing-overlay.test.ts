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

const RULE = '─'.repeat(20);
/** An agent's box with `a` echoed in it, and a second letter on its way. */
async function inBox() {
  const t = await setup();
  await t.write(`\x1b[H\x1b[2Jstep\r\n${RULE}\r\n❯ \r\n${RULE}\x1b[3;3H`);
  t.type('a');
  t.typed();
  await t.write('a');
  t.type('b');
  expect(t.layer.textContent).toBe('b ');
  return t;
}

const WIDE = '─'.repeat(30);
/** The machine's own picture comes in another size, as it does right after a terminal opens. */
async function repaint(t: Awaited<ReturnType<typeof setup>>, rows: string) {
  t.send({ t: 'snapshot', data: rows, cols: 30, rows: 8 } as TerminalEvent);
  t.term.resize(30, 8);
  await t.write(`\x1b[H\x1b[2J${rows}`);
}

it('keeps letters that are on their way when the terminal is painted in another size', async () => {
  const t = await inBox();
  await repaint(t, `more\r\nstep\r\n${WIDE}\r\n❯ a\r\n${WIDE}\x1b[4;4H`);
  expect(t.layer.textContent).toBe('b ');
  t.type('c');
  expect(t.layer.textContent).toBe('bc ');
  t.typed();
  await t.write('bc');
  expect(t.layer.hidden).toBe(true);
  t.dispose();
});

const FOLDED = `step\r\n${RULE.slice(0, 20)}\r\n${RULE.slice(0, 10)}\r\n❯ a\r\n${RULE}\x1b[3;3H`;
const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

it('keeps the letters unseen while the new size has the box folded, however late the agent is', async () => {
  const t = await inBox();
  await repaint(t, FOLDED);
  expect(t.layer.hidden).toBe(true);
  t.type('c');
  await later(300);
  expect(t.layer.hidden).toBe(true);
  await t.write(`\x1b[H\x1b[2Jstep\r\n${WIDE}\r\n❯ a\r\n${WIDE}\x1b[3;4H`);
  expect(t.layer.textContent).toBe('bc ');
  t.dispose();
});

it('gives the letters up when the box does not come back', async () => {
  const t = await inBox();
  await repaint(t, FOLDED);
  await later(2100);
  await t.write(`\x1b[H\x1b[2Jstep\r\n${WIDE}\r\n❯ a\r\n${WIDE}\x1b[3;4H`);
  expect(t.layer.hidden).toBe(true);
  t.dispose();
});

it.each([
  ['a password question', 'Password: '],
  ['a menu', 'Allow this?\r\n❯ 1. Yes\r\n  2. No\x1b[2;3H'],
  ['a shell', '$ '],
  ['another agent', `${WIDE}\r\n> \r\n${WIDE}\x1b[2;3H`],
])('never shows the letters again once %s came in place of the box', async (_, picture) => {
  const t = await inBox();
  const shown = vi.fn();
  const watch = new MutationObserver(() => t.layer.hidden || shown(t.layer.textContent));
  await repaint(t, FOLDED);
  watch.observe(t.layer, { attributes: true, childList: true });
  await later(200);
  await t.write(`\x1b[H\x1b[2J${picture}`);
  t.type('c');
  t.typed();
  await later(150);
  await t.write(`\x1b[H\x1b[2J${picture}`);
  await t.write(`\x1b[H\x1b[2Jstep\r\n${WIDE}\r\n❯ a\r\n${WIDE}\x1b[3;4H`);
  await later(50);
  expect(shown).not.toHaveBeenCalled();
  expect(t.layer.hidden).toBe(true);
  watch.disconnect();
  t.dispose();
});

it('takes the letters back at once when the new picture asks something else', async () => {
  const t = await inBox();
  await repaint(t, 'Password: ');
  expect(t.layer.hidden).toBe(true);
  t.type('c');
  expect(t.layer.hidden).toBe(true);
  t.dispose();
});

it('takes the letters back in a shell when it is painted anew', async () => {
  const t = await setup();
  await t.prove();
  t.type('b');
  await repaint(t, '$ a');
  t.type('c');
  expect(t.layer.hidden).toBe(true);
  t.dispose();
});
