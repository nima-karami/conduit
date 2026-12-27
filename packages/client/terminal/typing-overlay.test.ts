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
  const rendered = { dispose: vi.fn() };
  Object.assign(term, { element, textarea: null, onRender: () => rendered });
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
  const write = (data: string) => new Promise<void>((done) => term.write(data, done));
  await write('$ ');
  let seq = 0;
  const canvas = screen.querySelector('canvas') as HTMLCanvasElement;
  return {
    write,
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
