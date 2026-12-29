// @vitest-environment jsdom
import { MCP_ADAPTERS } from '@conduit/workspace/conduit-mcp/adapters';
import { inputBoxPrompt } from '@conduit/workspace/input-box-rows';
import { Terminal } from '@xterm/headless';
import type { Terminal as BrowserTerminal } from '@xterm/xterm';
import { describe, expect, it, vi } from 'vitest';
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

async function setup({
  agent = '',
  cols = 20,
  rows,
}: {
  agent?: string;
  cols?: number;
  rows?: number;
} = {}) {
  const prompt = inputBoxPrompt(MCP_ADAPTERS.find(({ id }) => id === agent)?.screen);
  const term = new Terminal({
    cols,
    rows: rows ?? (agent === 'codex' ? 16 : 5),
    allowProposedApi: true,
  });
  const element = document.createElement('div');
  element.innerHTML = '<div class="xterm-screen"><canvas></canvas></div>';
  const screen = element.firstElementChild as HTMLElement;
  Object.defineProperties(screen, {
    clientWidth: { value: 200, configurable: true },
    clientHeight: { value: term.rows * 20, configurable: true },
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
    () => prompt,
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

// These screens follow the row shapes in the Codex 0.179.0 source.
it('keeps letters out of the overlay while Codex draws a question answer mask', async () => {
  const t = await setup({ agent: 'codex', cols: 54 });
  const question = '  Question 1/1 (1 unanswered)\r\n  Enter a sample answer\r\n  › ';
  await t.write(paint(question));
  t.type('a');
  t.type('b');
  expect(t.layer.hidden).toBe(true);
  t.typed();
  await t.write('**');
  expect(t.layer.hidden).toBe(true);
  t.dispose();
});

const bedrock = '  Enter your Amazon Bedrock API key.\r\n  Bedrock API key: ';

it('waits for both letters in a Codex form whose only cue is its bare heading', async () => {
  const t = await setup({ agent: 'codex', cols: 54 });
  await t.write(paint('  Field 2/2\r\n  › '));
  t.type('a');
  expect(t.layer.hidden).toBe(true);
  t.typed();
  await t.write('*');
  t.type('b');
  expect(t.layer.hidden).toBe(true);
  t.dispose();
});

it('waits for the echo in a 12-row Codex pane', async () => {
  const t = await setup({ agent: 'codex', rows: 12 });
  await t.write(paint('› '));
  t.type('a');
  expect(t.layer.hidden).toBe(true);
  t.dispose();
});

it('draws the first letter when a Codex pane grows to 13 rows', async () => {
  const t = await setup({ agent: 'codex', rows: 12 });
  await t.write(paint('› '));
  t.term.resize(20, 13);
  await t.write(paint('› '));
  t.type('a');
  expect(t.layer.textContent).toBe('a ');
  t.dispose();
});

it.each([
  ['Bedrock API key', bedrock],
  ['AWS secret access key', '  Enter your AWS access keys.\r\n> AWS secret access key: '],
])('waits for every picture while typing a Codex %s', async (_, field) => {
  const t = await setup({ agent: 'codex', cols: 60 });
  for (const laterKeys of [['b', 'c'], ['bc']]) {
    await t.write(paint(field));
    t.type('a');
    expect(t.layer.hidden).toBe(true);
    t.typed();
    await t.write(paint(`${field}a`));
    let count = 0;
    for (const keys of laterKeys) {
      t.type(keys);
      expect(t.layer.hidden).toBe(true);
      t.typed();
      count += keys.length;
      await t.write(paint(field + '•'.repeat(count) + keys.slice(-1)));
      expect(t.layer.hidden).toBe(true);
    }
  }
  t.dispose();
});

it('clears a guess as a blocking screen appears and resumes after a fresh echo', async () => {
  const t = await setup({ agent: 'codex', cols: 60 });
  await t.prove();
  t.type('b');
  expect(t.layer.textContent).toBe('b ');
  await t.write(paint('$ a\r\n  Enter your Amazon Bedrock API key.\x1b[1;4H'));
  expect(t.layer.hidden).toBe(true);
  t.typed();
  await t.write('b');
  await t.write(paint('$ '));
  t.type('c');
  expect(t.layer.hidden).toBe(true);
  t.typed();
  await t.write('c');
  t.type('d');
  expect(t.layer.textContent).toBe('d ');
  expect(t.text()).toBe('$ c');
  t.typed();
  await t.write('d');
  expect(t.text()).toBe('$ cd');
  expect(t.layer.hidden).toBe(true);
  t.dispose();
});

it('draws the first letter when an untouched sign-in screen returns to the Codex composer', async () => {
  const t = await setup({ agent: 'codex', cols: 60 });
  await t.write(paint('› '));
  t.type('a');
  t.typed();
  await t.write('a');
  await t.write(paint(bedrock));
  await t.write(paint('› '));
  t.type('b');
  expect(t.layer.textContent).toBe('b ');
  t.dispose();
});

it.each([true, false])(
  'keeps sign-in keys out of the composer, confirmation before redraw: %s',
  async (early) => {
    const t = await setup({ agent: 'codex', cols: 60 });
    await t.write(paint('› '));
    t.type('a');
    t.typed();
    await t.write('a');
    await t.write(paint(bedrock));
    t.type('s');
    expect(t.layer.hidden).toBe(true);
    if (early) t.typed();
    await t.write(paint('› '));
    expect(t.layer.hidden).toBe(true);
    if (!early) t.typed();
    expect(t.layer.hidden).toBe(true);
    t.type('b');
    expect(t.layer.hidden).toBe(true);
    t.typed();
    await t.write('b');
    t.type('c');
    expect(t.layer.hidden).toBe(true);
    expect(t.text()).toBe('› b');
    t.typed();
    await t.write('c');
    t.type('d');
    expect(t.layer.textContent).toBe('d ');
    expect(t.text()).toBe('› bc');
    t.typed();
    await t.write('d');
    expect(t.text()).toBe('› bcd');
    t.dispose();
  },
);

it.each(['step', '❯ 1. old'])(
  'draws a numbered draft in Claude with %s above the box',
  async (above) => {
    const t = await setup({ agent: 'claude' });
    const draw = (text: string) => t.write(box(20, text).replace('step', above));
    await draw('');
    t.type('1. ');
    t.typed();
    await draw('1. ');
    t.type('b');
    expect(t.layer.textContent).toBe('b ');
    t.dispose();
  },
);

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
  expect(t.layer.hidden).toBe(true);
  t.typed();
  await t.write(box(16, 'abcd'));
  t.type('e');
  expect(t.layer.textContent).toBe('e ');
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
  expect(t.layer.hidden).toBe(true);
  t.typed();
  await t.write('d');
  t.type('e');
  expect(t.layer.textContent).toBe('e ');
  t.dispose();
});

/** Every text the layer had from now on. */
function watch(t: Awaited<ReturnType<typeof setup>>) {
  const shown: string[] = [];
  new MutationObserver(() => {
    if (!t.layer.hidden) shown.push(t.layer.textContent ?? '');
  }).observe(t.layer, { attributes: true, childList: true });
  return shown;
}

it.each([
  ['Alt and a letter', '\x1bb'],
  ['Up in application mode', '\x1bOA'],
  ['Home', '\x1b[H'],
  ['a key with a modifier', '\x1b[1;5D'],
])('draws nothing for %s', async (_, key) => {
  const t = await setup();
  await t.write(box(20));
  for (const letter of 'foo') t.type(letter);
  t.typed();
  await t.write('foo');
  const shown = watch(t);
  t.type(key);
  t.typed();
  await t.write('\x1b[3;3H');
  await later(100);
  expect(shown).toEqual([]);
  t.dispose();
});

const LEFTOVER = {
  codex: '› ask\r\n\r\n  gpt · 80% left\r\n',
  cursor: '→ ask\r\n\r\n  Auto\r\n',
};
it.each(Object.entries(LEFTOVER))(
  'never draws a password below the box that %s left behind',
  async (agent, left) => {
    const t = await setup({ agent, rows: agent === 'codex' ? 16 : 8 });
    await t.write(paint(`${left}$ `));
    t.type('\r');
    t.typed();
    await t.write('\r\nPassword: ');
    const shown = watch(t);
    for (const key of 'hunter') t.type(key);
    t.typed();
    await later(50);
    expect(shown).toEqual([]);
    t.dispose();
  },
);

it('never draws a password where an agent’s prompt sign stands before other text', async () => {
  const t = await setup({ agent: 'codex' });
  await t.write(paint('› Password: '));
  const shown = watch(t);
  for (const key of 'hunter') t.type(key);
  t.typed();
  await later(50);
  expect(shown).toEqual([]);
  t.dispose();
});

it('waits for the echo where an agent leaves the cursor below its input', async () => {
  const t = await setup({ agent: 'cursor', rows: 8 });
  await t.write(paint('→ \r\n\r\n  Auto\r\n  ~/work\r\n\r\n'));
  const shown = watch(t);
  t.type('a');
  t.typed();
  await later(50);
  expect(shown).toEqual([]);
  t.dispose();
});

it('draws the first letter in an empty Codex box, and goes on in the next row of the draft', async () => {
  const t = await setup({ agent: 'codex' });
  await t.write(paint('› '));
  t.type('a');
  expect(t.layer.textContent).toBe('a ');
  t.typed();
  await t.write('a');
  await t.write(paint('› a\r\n  '));
  t.type('b');
  expect(t.layer.textContent).toBe('b ');
  expect(t.layer.style.top).toBe('20px');
  t.dispose();
});

it('takes a letter back in the very picture in which a program in a shell asks for a password', async () => {
  const t = await setup();
  await t.prove();
  t.type('b');
  expect(t.layer.hidden).toBe(false);
  await t.write('\r\nPassword: ');
  expect(t.layer.hidden).toBe(true);
  t.dispose();
});

it('draws no letter between a resize and the next picture', async () => {
  const t = await setup();
  await t.write(box(20));
  shrink(t);
  t.type('b');
  expect(t.layer.hidden).toBe(true);
  t.dispose();
});

it('waits for an echo after letters that were typed while the box was away', async () => {
  const t = await inBox();
  t.type('\r');
  t.typed();
  await t.write(paint('Allow this?\r\n\r\n'));
  t.type('y');
  t.typed();
  // Its cursor comes to its place in a second picture.
  await t.write(`${box(20)}\x1b[3;2H`);
  await t.write('\x1b[3;3H');
  await later(100);
  t.type('b');
  expect(t.layer.hidden).toBe(true);
  t.stop();
});

it('takes a letter back at once when a program in a shell reads from an empty row', async () => {
  const t = await setup();
  await t.prove();
  t.type('b');
  await t.write('\r\n');
  expect(t.layer.hidden).toBe(true);
  t.type('p');
  expect(t.layer.hidden).toBe(true);
  t.dispose();
});

/** Types a line that the program echoes, and Enter. */
async function enterLine(t: Awaited<ReturnType<typeof setup>>, text: string) {
  for (const key of text) {
    t.type(key);
    t.typed();
    await t.write(key);
  }
  t.type('\r');
  t.typed();
}
/** What the layer shows of a secret typed into this terminal as it is now. */
async function typeSecret(t: Awaited<ReturnType<typeof setup>>) {
  const shown = watch(t);
  for (const key of 'hunter') {
    t.type(key);
    await later(10);
  }
  t.typed();
  await later(100);
  return shown;
}
const EMPTY = {
  claude: `\x1b[H\x1b[2J${'─'.repeat(20)}\r\n❯ \r\n${'─'.repeat(20)}\x1b[2;3H`,
  codex: paint('› '),
};
const RULE = '─'.repeat(20);

describe.each(['claude', 'codex'] as const)('in the box of %s after it was used', (agent) => {
  it.each([
    ['once it is empty again', undefined],
    ['after a key nobody can foresee', '\x1bb'],
  ])('never draws a password asked for there %s', async (_, key) => {
    const t = await setup({ agent, rows: agent === 'codex' ? 16 : 8 });
    await t.write(EMPTY[agent]);
    await enterLine(t, 'ask');
    await t.write(EMPTY[agent]);
    await later(100);
    if (key) {
      t.type(key);
      t.typed();
    }
    await t.write('Password: ');
    await later(100);
    expect(await typeSecret(t)).toEqual([]);
    t.dispose();
  });

  it('never draws a password asked for in the first picture after Enter', async () => {
    const t = await setup({ agent, rows: agent === 'codex' ? 16 : 8 });
    await t.write(EMPTY[agent]);
    await enterLine(t, 'ask');
    await t.write(`${EMPTY[agent]}Password: `);
    expect(await typeSecret(t)).toEqual([]);
    t.dispose();
  });

  it('never puts a sent message back when its pictures come before the word that the keys arrived', async () => {
    const t = await setup({ agent, rows: agent === 'codex' ? 16 : 8 });
    await t.write(EMPTY[agent]);
    t.type('o');
    t.type('k');
    await t.write('ok');
    t.type('\r');
    await t.write(EMPTY[agent]);
    expect(t.layer.hidden).toBe(true);
    t.type('n');
    expect(t.layer.textContent).not.toContain('o');
    t.typed();
    expect(t.layer.textContent).toBe('n ');
    t.dispose();
  });

  it('draws the first letter of the next message', async () => {
    const t = await setup({ agent, rows: agent === 'codex' ? 16 : 8 });
    await t.write(EMPTY[agent]);
    await enterLine(t, 'ask');
    await t.write(EMPTY[agent]);
    await later(100);
    t.type('n');
    expect(t.layer.textContent).toBe('n ');
    t.dispose();
  });
});

it.each([
  ['claude', `${RULE}\r\n❯ $ \r\n  two\r\n${RULE}\x1b[2;5H`, '\r\x1b[K\nPassword: '],
  ['claude', `${RULE}\r\n❯ one\r\n$ \r\n\r\n${RULE}\x1b[3;3H`, '\r\x1b[K\n'],
  ['codex', '› $ ', '\r\n  Password: '],
  ['codex', '› one\r\n  $ ', '\r\n  Password: '],
])(
  'never draws a password that a shell asks for in the old box of %s',
  async (agent, old, asks) => {
    const t = await setup({ agent, rows: agent === 'codex' ? 16 : 8 });
    await t.write(paint(old));
    await enterLine(t, 'sudo ls');
    await t.write(asks);
    await later(100);
    expect(await typeSecret(t)).toEqual([]);
    t.dispose();
  },
);

it.each([
  ['a shell', '', '\r\nPassword: '],
  ['the box of an agent', 'claude', `${EMPTY.claude}Password: `],
])('never draws a password that %s masks', async (_, agent, asks) => {
  for (const secret of ['hu*ter', '*unter']) {
    const t = await setup({ agent, rows: 8 });
    if (agent) await t.write(EMPTY.claude);
    await enterLine(t, 'su');
    await t.write(asks);
    await later(100);
    const shown = watch(t);
    for (const key of secret) {
      t.type(key);
      t.typed();
      await t.write('*');
      await later(50);
    }
    expect(shown, secret).toEqual([]);
    t.dispose();
  }
});

it('takes a letter under way back in the very picture in which the box asks behind its prompt sign', async () => {
  const t = await setup({ agent: 'claude', rows: 8 });
  await t.write(EMPTY.claude);
  t.type('b');
  expect(t.layer.textContent).toBe('b ');
  await t.write('Password: ');
  expect(t.layer.hidden).toBe(true);
  expect(await typeSecret(t)).toEqual([]);
  t.dispose();
});

it('never draws what was typed at a question in the box once the question is gone', async () => {
  const t = await setup({ agent: 'claude', rows: 8 });
  await t.write(EMPTY.claude);
  await enterLine(t, 'ask');
  await t.write(`${EMPTY.claude}Password: `);
  const shown = await typeSecret(t);
  await t.write(EMPTY.claude);
  await later(100);
  t.type('u');
  t.typed();
  await t.write('u');
  await later(100);
  expect(shown).toEqual([]);
  t.dispose();
});

it('never draws what was typed ahead of a question in the box', async () => {
  const t = await setup({ agent: 'claude', rows: 8 });
  await t.write(EMPTY.claude);
  await enterLine(t, 'ask');
  const shown = watch(t);
  for (const key of 'hunter') t.type(key);
  await t.write(`${EMPTY.claude}Password: `);
  t.typed();
  await later(100);
  await t.write(EMPTY.claude);
  await later(100);
  t.type('h');
  t.typed();
  await t.write('h');
  await later(100);
  expect(shown).toEqual([]);
  t.dispose();
});

it('draws letters again after an echo behind text that the agent put in the box', async () => {
  const t = await setup({ agent: 'claude', rows: 8 });
  await t.write(EMPTY.claude);
  t.type('\x1b[A');
  t.typed();
  await t.write('old');
  await later(100);
  t.type('a');
  expect(t.layer.textContent).toBe('');
  t.typed();
  await t.write('a');
  await later(100);
  t.type('b');
  expect(t.layer.textContent).toBe('b ');
  t.dispose();
});
