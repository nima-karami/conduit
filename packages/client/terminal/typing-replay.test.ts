// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { MCP_ADAPTERS } from '@conduit/workspace/conduit-mcp/adapters';
import { inputBoxPrompt } from '@conduit/workspace/input-box-rows';
import { Terminal } from '@xterm/headless';
import type { Terminal as BrowserTerminal } from '@xterm/xterm';
import { afterEach, expect, it, vi } from 'vitest';
import type { TerminalEvent } from '../host/remote-session';
import { bindTypingOverlay } from './typing-overlay';

/** What a program on the other machine received and drew, by that machine's clock. */
interface Recording {
  cols: number;
  rows: number;
  /** The first one is the screen before the first key. */
  events: [at: number, kind: 'key' | 'out', data: string][];
}
interface Link {
  /** One way, in ms. */
  way: number;
  /** Up to this much more for each message; the order stays. */
  jitter?: number;
  /** The program's output comes this much later than its keys were taken. */
  lag?: (at: number) => number;
  /** Each output arrives in this many pieces, 12 ms apart. */
  pieces?: number;
  /** The other machine's terminal layer drops the marks around a redraw, and paints row by row. */
  unmarked?: boolean;
}
interface Seen {
  at: number;
  text: string;
  /** Letters before the cursor, blanks aside, and the blanks right before it; null while it's hidden. */
  caret: [number, number] | null;
  /** Letters that the machine hasn't shown yet are drawn over the picture. */
  drawn: boolean;
  /** The terminal's own picture. */
  picture: string;
}
const ESC = '\x1b';
const NEW_ROW = new RegExp(`${ESC}\\[\\d*(;\\d*)?H|\\r?\\n`);
const CELL = 10;
const FRAME = 1000 / 60;

function random(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

function boxOf(
  rows: string[][],
  cursor: { x: number; y: number } | null,
): Pick<Seen, 'text' | 'caret'> | null {
  let top = rows.length - 1;
  while (top >= 0 && !/^[❯›]$/.test(rows[top][0])) top--;
  if (top < 0) return null;
  let text = '';
  let caret: Seen['caret'] = null;
  for (let y = top; y < rows.length; y++) {
    const cells = rows[y].slice(2);
    const line = cells.join('');
    if (y > top && (/^─/.test(rows[y][0]) || (!line.trim() && cursor?.y !== y))) break;
    if (cursor?.y === y) {
      const before = cells.slice(0, Math.max(0, cursor.x - 2)).join('');
      const blanks = before.length - before.trimEnd().length;
      caret = [text.length + before.replace(/ /g, '').length, before.trim() ? blanks : -1];
    }
    text += line.replace(/ /g, '');
  }
  return { text, caret };
}

function cut(data: string, { pieces = 1, unmarked }: Link) {
  const parts: string[] = [];
  const size = Math.ceil(data.length / pieces);
  let from = 0;
  while (from < data.length) {
    let to = from + size;
    if (unmarked) {
      const row = data.slice(to).search(NEW_ROW);
      to = row < 0 ? data.length : to + row;
    }
    parts.push(data.slice(from, to));
    from = to;
  }
  return parts;
}

/** Every frame of a recording as the person at the other end of the link sees it. */
async function replay(agent: 'claude' | 'codex', recording: Recording, link: Link) {
  const { cols, rows, events } = recording;
  const mark = 1;
  vi.useFakeTimers();
  const bytes = (data: string) => Uint8Array.from(data, (c) => c.charCodeAt(0));
  const term = new Terminal({ cols, rows, allowProposedApi: true });
  const element = document.createElement('div');
  element.innerHTML = '<div class="xterm-screen"><canvas></canvas></div>';
  const screen = element.firstElementChild as HTMLElement;
  Object.defineProperties(screen, {
    clientWidth: { value: cols * CELL },
    clientHeight: { value: rows * CELL },
  });
  let rendered = () => {};
  Object.assign(term, {
    element,
    textarea: null,
    onRender: (listener: () => void) => {
      rendered = listener;
      return { dispose() {} };
    },
  });
  for (const [, kind, data] of events.slice(0, mark)) if (kind === 'out') term.write(bytes(data));
  await vi.advanceTimersByTimeAsync(100);
  let send: (event: TerminalEvent) => void = () => {};
  const prompt = inputBoxPrompt(MCP_ADAPTERS.find((adapter) => adapter.id === agent)?.screen);
  const dispose = bindTypingOverlay(
    term as unknown as BrowserTerminal,
    (listener) => {
      send = listener;
      return () => {};
    },
    () => prompt,
  );
  const layer = screen.querySelector<HTMLElement>('.typing-overlay');

  const rnd = random(7);
  const start = events[mark][0] - link.way;
  const plan: { at: number; run: () => void }[] = [];
  let back = 0;
  let seq = 0;
  const pressed: number[] = [];
  for (const [at, kind, data] of events.slice(mark)) {
    const jitter = () => rnd() * (link.jitter ?? 0);
    if (kind === 'key') {
      const mine = ++seq;
      pressed.push(at - link.way - start);
      plan.push({ at: at - link.way - start, run: () => send({ t: 'typing', data, seq: mine }) });
      const ack = at + link.way + jitter() - start;
      plan.push({ at: ack, run: () => send({ t: 'typed', seq: mine }) });
    } else {
      const parts = cut(
        link.unmarked ? data.replaceAll(`${ESC}[?2026h`, '').replaceAll(`${ESC}[?2026l`, '') : data,
        link,
      );
      for (const [i, part] of parts.entries()) {
        const lag = link.lag?.(at - start) ?? 0;
        back = Math.max(back, at + link.way + jitter() + lag + i * 12 - start);
        plan.push({ at: back, run: () => term.write(bytes(part)) });
      }
    }
  }
  plan.sort((a, b) => a.at - b.at);

  const seen: Seen[] = [];
  let picture: { cells: string[][]; cursor: { x: number; y: number } | null } = {
    cells: [],
    cursor: null,
  };
  let heldSince: number | null = null;
  const cell = term.buffer.active.getNullCell();
  const core = (
    term as unknown as {
      _core: {
        coreService: { isCursorHidden: boolean; decPrivateModes: { synchronizedOutput: boolean } };
      };
    }
  )._core.coreService;
  const end = plan[plan.length - 1].at + 600;
  let next = 0;
  let now = 0;
  const go = async (to: number) => {
    await vi.advanceTimersByTimeAsync(Math.max(0, to - now));
    now = Math.max(now, to);
  };
  for (let frame = FRAME; frame < end; frame += FRAME) {
    while (next < plan.length && plan[next].at <= frame) {
      await go(plan[next].at);
      plan[next++].run();
    }
    await go(frame);
    // As xterm's RenderService: while a program draws a synchronized frame, the last picture stays, for 1 s at most.
    const { synchronizedOutput: held } = core.decPrivateModes;
    heldSince = held ? (heldSince ?? now) : null;
    if (heldSince === null || now - heldSince > 1000) {
      const buf = term.buffer.active;
      const cells = Array.from({ length: rows }, (_, y) => {
        const line = buf.getLine(buf.baseY + y);
        return Array.from({ length: cols }, (_, x) => line?.getCell(x, cell)?.getChars() || ' ');
      });
      picture = { cells, cursor: core.isCursorHidden ? null : { x: buf.cursorX, y: buf.cursorY } };
      rendered();
    }
    const cells = picture.cells.map((row) => [...row]);
    let { cursor } = picture;
    const drawn = !!layer && !layer.hidden;
    if (drawn && layer) {
      const y = Math.round(Number.parseFloat(layer.style.top) / CELL);
      const from = Math.round(Number.parseFloat(layer.style.left) / CELL);
      [...layer.children].forEach((child, i) => {
        const span = child as HTMLElement;
        cells[y][from + i] = span.textContent || ' ';
        if (span.style.boxShadow) cursor = { x: from + i, y };
      });
    }
    const box = boxOf(cells, cursor);
    const text = picture.cells.map((row) => row.join('')).join('\n');
    seen.push({ at: now, drawn, picture: text, ...(box ?? { text: '', caret: null }) });
  }
  dispose();
  term.dispose();
  return { seen, pressed };
}

/** The line after each key, in the same form as what is seen. */
function lines(recording: Recording) {
  let text = '';
  let col = 0;
  const form = () => {
    const before = text.slice(0, col);
    return {
      text: text.replace(/ /g, ''),
      caret: [before.replace(/ /g, '').length, before.length - before.trimEnd().length] as [
        number,
        number,
      ],
    };
  };
  const all = [form()];
  for (const [, kind, data] of recording.events.slice(1)) {
    if (kind !== 'key') continue;
    if (data === '\x1b[D') col = Math.max(0, col - 1);
    else if (data === '\x1b[C') col = Math.min(text.length, col + 1);
    else if (data === '\x7f') {
      text = text.slice(0, Math.max(0, col - 1)) + text.slice(col);
      col = Math.max(0, col - 1);
    } else {
      text = text.slice(0, col) + data + text.slice(col);
      col++;
    }
    all.push(form());
  }
  return all;
}

/** How often what was shown went back to an earlier key, and how often it was no line the person typed. */
function stepsBack(recording: Recording, { seen, pressed }: Awaited<ReturnType<typeof replay>>) {
  const wanted = lines(recording);
  const fits = (k: number, s: Seen) =>
    wanted[k].text === s.text &&
    (!s.caret ||
      (wanted[k].caret[0] === s.caret[0] &&
        (s.caret[1] === -1 || wanted[k].caret[1] === s.caret[1])));
  let at = 0;
  const back: { at: number; from: number; to: number }[] = [];
  const odd: string[] = [];
  let behind = 0;
  for (const s of seen) {
    const typed = pressed.filter((p) => p <= s.at).length;
    let k = at;
    while (k <= typed && !fits(k, s)) k++;
    if (k > typed) {
      k = at - 1;
      while (k >= 0 && !fits(k, s)) k--;
      if (k >= 0) back.push({ at: s.at, from: at, to: k });
    }
    if (k < 0) {
      odd.push(s.text);
    } else at = k;
    behind += typed - at;
  }
  return { back, odd, reached: at, keys: pressed.length, behind: behind / seen.length };
}

const recorded = (name: string) =>
  JSON.parse(readFileSync(`test/fixtures/typing-echo/${name}.json`, 'utf8')) as Recording;
/** For 400 ms of every 3 s, what the program draws is held up. */
const stalls = (ms: number) => (at: number) => (at % 3000 < 400 ? ms : 0);
afterEach(() => {
  vi.useRealTimers();
});

it.each(
  (['claude', 'codex'] as const).flatMap((agent) =>
    (
      [
        ['at 50 ms', { way: 25 }],
        ['at 200 ms', { way: 100 }],
        ['with jitter', { way: 50, jitter: 80 }],
        ['always 300 ms late', { way: 50, lag: () => 300 }],
        ['always 3 s late', { way: 50, lag: () => 3000 }],
        ['with stalls', { way: 50, lag: stalls(600) }],
        ['without redraw marks', { way: 50, unmarked: true }],
        ['in 2 pieces without marks', { way: 50, pieces: 2, unmarked: true }],
        ['in 3 pieces without marks', { way: 50, pieces: 3, unmarked: true }],
        ['in uneven pieces without marks', { way: 50, jitter: 80, pieces: 3, unmarked: true }],
        ['with everything in pieces', { way: 50, jitter: 80, pieces: 3, lag: stalls(600) }],
      ] as [string, Link][]
    ).map(([link, how]) => [agent, link, how] as const),
  ),
)('nothing typed to a working %s goes back %s', async (agent, _link, how) => {
  const recording = recorded(`${agent}-working`);
  const result = stepsBack(recording, await replay(agent, recording, how));
  expect(result.back).toEqual([]);
  expect(result.odd).toEqual([]);
  expect(result.reached).toBe(result.keys);
  // Guessing nothing would never go back either.
  // What is typed while the cursor is away from the input line waits for it.
  const most = how.unmarked && how.jitter ? 1 : 0.5;
  expect(result.behind).toBeLessThan(how.lag?.(0) === 3000 ? 5 : most);
});

it('takes the letters back in the very picture in which Codex asks for permission instead', async () => {
  const recording = recorded('codex-asks');
  // Codex asks once nothing was typed for a moment. Here the person goes on before the question has arrived.
  const question = recording.events.findIndex(([, , data]) =>
    data.includes('Would you like to run'),
  );
  const [at] = recording.events[question];
  recording.events.splice(question + 1, 0, [at, 'key', 'y'], [at, 'key', 'e'], [at, 'key', 's']);
  const { seen } = await replay('codex', recording, { way: 100 });
  const asked = seen.findIndex(({ picture }) => picture.includes('Would you like to run'));
  expect(asked).toBeGreaterThan(0);
  expect(seen[asked - 1].drawn).toBe(true);
  expect(seen.slice(asked).filter(({ drawn }) => drawn)).toEqual([]);
});

it('goes on when Claude asks above a line that stays as it is', async () => {
  const recording = recorded('claude-asks');
  const run = await replay('claude', recording, { way: 100 });
  expect(run.seen.some(({ picture }) => picture.includes('Do you want to proceed?'))).toBe(true);
  const result = stepsBack(recording, run);
  expect(result.back).toEqual([]);
  expect(result.odd).toEqual([]);
});

it('keeps to the picture on screen when a program never ends its redraw', async () => {
  const { cols, rows, events } = recorded('claude-asks');
  const { seen } = await replay(
    'claude',
    {
      cols,
      rows,
      events: [
        events[0],
        [0, 'key', 'a'],
        [50, 'out', '\x1b[?2026h\x1b[2J\x1b[HPassword: '],
        [100, 'key', 'b'],
        [200, 'key', 'c'],
        [1500, 'out', ' '],
      ],
    },
    { way: 25 },
  );
  // xterm gives up on the program after a second and shows what there is.
  const shown = seen.findIndex(({ picture }) => picture.includes('Password:'));
  expect(seen[shown].at).toBeGreaterThan(1000);
  expect(seen[shown - 1]).toMatchObject({ text: 'abc', drawn: true });
  expect(seen.slice(shown).filter(({ drawn }) => drawn)).toEqual([]);
});
