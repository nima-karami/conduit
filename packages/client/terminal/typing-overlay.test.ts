// @vitest-environment jsdom
import { Terminal } from '@xterm/headless';
import type { Terminal as BrowserTerminal } from '@xterm/xterm';
import { expect, it, vi } from 'vitest';
import type { TerminalEvent } from '../host/remote-session';
import { bindTypingOverlay } from './typing-overlay';

async function setup() {
  const term = new Terminal({ cols: 20, rows: 5, allowProposedApi: true });
  const element = document.createElement('div');
  element.innerHTML = '<div class="xterm-screen"><canvas></canvas></div>';
  const screen = element.firstElementChild as HTMLElement;
  Object.defineProperties(screen, {
    clientWidth: { value: 200 },
    clientHeight: { value: 100 },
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

it('keeps the letters while a redraw has the cursor elsewhere, but only for a moment', async () => {
  const t = await inBox();
  await t.write('\x1b[1;5H');
  expect(t.layer.hidden).toBe(false);
  expect(t.layer.textContent).toBe('b ');
  await vi.waitFor(() => expect(t.layer.hidden).toBe(true), 1000);
  t.dispose();
});

it('draws nothing that is typed while the cursor is elsewhere, until it is back', async () => {
  const t = await inBox();
  await t.write('\x1b[1;5H');
  t.type('c');
  expect(t.layer.textContent).toBe('b ');
  await t.write('\x1b[3;4H');
  expect(t.layer.textContent).toBe('bc ');
  t.dispose();
});

it.each([
  ['its line is gone', '\x1b[3;1H\x1b[K\x1b[1;5H'],
  ['its line has another text', '\x1b[3;1H❯ x\x1b[1;5H'],
  ['its box is gone', '\x1b[2;1H\x1b[K\x1b[1;5H'],
])('takes the letters back at once when the cursor leaves and %s', async (_what, data) => {
  const t = await inBox();
  await t.write(data);
  expect(t.layer.hidden).toBe(true);
  t.dispose();
});
