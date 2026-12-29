import { qualify } from '@conduit/workspace/contracts/machine-id';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  changesLoad,
  diffLoad,
  fileLoad,
  folderLoad,
  sessionLoad,
  terminalLoad,
} from './load-times';
import { createLoads } from './loads';

const machine = '7d0c1c43-9c0e-4a57-9d9c-0d7f5f0a8a11';
const at = (id: string) => qualify(machine, id);
const trace = 'b2'.repeat(16);
let now: number;
let wall: number;
let hidden: boolean;
let pressed: number | null;
let paints: (() => void)[];
beforeEach(() => {
  vi.useFakeTimers();
  [now, wall, hidden, pressed, paints] = [1000, 5_000_000, false, null, []];
});
afterEach(() => void vi.useRealTimers());

function setup() {
  const write = vi.fn();
  const writeSum = vi.fn();
  const loads = createLoads({
    now: () => now,
    wall: () => wall,
    hidden: () => hidden,
    pressed: () => pressed,
    painted: (run) => void paints.push(run),
    write,
    writeSum,
  });
  return {
    loads,
    write,
    writeSum,
    records: () => write.mock.calls.map(([, message, data]) => ({ message, ...data })),
  };
}
/** Both clocks and the timers together, as while a computer is awake. */
function pass(ms: number) {
  for (let left = ms; left > 0; left -= 100) {
    now += Math.min(left, 100);
    wall += Math.min(left, 100);
    vi.advanceTimersByTime(Math.min(left, 100));
  }
}
function paint() {
  for (const run of paints.splice(0)) run();
}
const content = (path: string, more: object = {}, doc: object = {}): HostToWebview => ({
  type: 'fileContent',
  doc: { path, content: 'text', language: 'typescript', truncated: false, binary: false, ...doc },
  ...more,
});
const readFile = (path: string) => ({ type: 'readFile', path }) as const;

it('says where the time of an open on another machine went', () => {
  const { loads, write } = setup();
  const path = at('/p/a.ts');
  loads.begin(fileLoad(path), 'file', path);
  pass(300);
  loads.left(machine, readFile('/p/a.ts'), 'c1');
  pass(2000);
  loads.answered(content(path, { times: { trace, accessMs: 20, readMs: 80 } }));
  loads.drawn(fileLoad(path));
  pass(50);
  paint();
  const data = {
    kind: 'text',
    where: 'other',
    via: 'relay',
    connectMs: 300,
    accessMs: 20,
    readMs: 80,
    restMs: 1900,
    drawMs: 50,
    bytes: 4,
    durationMs: 2350,
    slow: true,
  };
  expect(write.mock.calls).toEqual([['warn', 'opened', data, trace]]);
});

it('takes the wait in the queue of the other machine out of the rest', () => {
  const { loads, records } = setup();
  const path = at('/p/a.ts');
  loads.begin(fileLoad(path), 'file', path);
  loads.left(machine, readFile('/p/a.ts'), 'c1');
  pass(1000);
  loads.answered(content(path, { times: { accessMs: 20, readMs: 80, queueMs: 600, ahead: 7 } }));
  loads.drawn(fileLoad(path));
  paint();
  expect(records()[0]).toMatchObject({ queueMs: 600, ahead: 7, restMs: 300, durationMs: 1000 });
});

it('counts from the click, and holds no name', () => {
  const { loads, write, records } = setup();
  pressed = now;
  pass(40);
  loads.begin(fileLoad('/marker/secret.ts'), 'file', '/marker/secret.ts');
  pass(10);
  loads.answered(content('/marker/secret.ts'));
  loads.drawn(fileLoad('/marker/secret.ts'));
  paint();
  expect(records()[0]).toMatchObject({ where: 'here', durationMs: 50, waitMs: 50, slow: false });
  expect(JSON.stringify(write.mock.calls)).not.toMatch(/marker|secret/);
});

it('has only the whole wait when the other machine is of an older version', () => {
  const { loads, records } = setup();
  const path = at('/p/a.ts');
  loads.begin(fileLoad(path), 'file', path);
  loads.left(machine, readFile('/p/a.ts'), 'c1');
  pass(700);
  loads.answered(content(path));
  loads.drawn(fileLoad(path));
  paint();
  expect(records()[0]).toMatchObject({ waitMs: 700, durationMs: 700 });
  expect(records()[0]).not.toHaveProperty('restMs');
});

it('opens as ever when the times are nonsense', () => {
  const { loads, write } = setup();
  loads.begin(fileLoad('/a.ts'), 'file', '/a.ts');
  pass(100);
  const times = { trace: '/etc/passwd', accessMs: -5, readMs: Number.POSITIVE_INFINITY };
  loads.answered(content('/a.ts', { times }));
  loads.drawn(fileLoad('/a.ts'));
  paint();
  expect(write).toHaveBeenCalledWith(
    'info',
    'opened',
    expect.objectContaining({ waitMs: 100 }),
    undefined,
  );
});

it('never says less than nothing for what is left', () => {
  const { loads, records } = setup();
  loads.begin(fileLoad('/a.ts'), 'file', '/a.ts');
  pass(100);
  loads.answered(content('/a.ts', { times: { accessMs: 90, readMs: 90 } }));
  loads.drawn(fileLoad('/a.ts'));
  paint();
  expect(records()[0]).toMatchObject({ restMs: 0, durationMs: 100 });
});

it('keeps two opens at the same time apart', () => {
  const { loads, records } = setup();
  loads.begin(fileLoad('/a.ts'), 'file', '/a.ts');
  pass(100);
  loads.begin(fileLoad('/b.pdf'), 'file', '/b.pdf');
  pass(100);
  loads.answered(content('/b.pdf', {}, { pdf: { dataUrl: '', bytes: 9 } }));
  loads.drawn(fileLoad('/b.pdf'));
  paint();
  pass(100);
  loads.answered(content('/a.ts'));
  loads.drawn(fileLoad('/a.ts'));
  paint();
  expect(records()).toMatchObject([
    { kind: 'pdf', durationMs: 100, bytes: 9 },
    { kind: 'text', durationMs: 300 },
  ]);
});

it('writes one record for a file that was clicked twice', () => {
  const { loads, records } = setup();
  loads.begin(fileLoad('/a.ts'), 'file', '/a.ts');
  pass(200);
  loads.begin(fileLoad('/a.ts'), 'file', '/a.ts');
  pass(100);
  loads.answered(content('/a.ts'));
  loads.drawn(fileLoad('/a.ts'));
  loads.answered(content('/a.ts'));
  loads.drawn(fileLoad('/a.ts'));
  paint();
  expect(records()).toMatchObject([{ message: 'opened', durationMs: 300 }]);
});

it('calls a tab that was closed before its content came abandoned', () => {
  const { loads, records } = setup();
  loads.begin(fileLoad('/a.ts'), 'file', '/a.ts');
  pass(400);
  loads.leave(fileLoad('/a.ts'));
  loads.answered(content('/a.ts'));
  loads.drawn(fileLoad('/a.ts'));
  paint();
  expect(records()).toEqual([
    {
      message: 'abandoned',
      kind: 'text',
      where: 'here',
      via: 'pipe',
      why: 'left',
      durationMs: 400,
    },
  ]);
});

it('counts a connection lost in the middle as waiting for the connection', () => {
  const { loads, records } = setup();
  const path = at('/p/a.ts');
  loads.begin(fileLoad(path), 'file', path);
  loads.left(machine, readFile('/p/a.ts'), 'c1');
  pass(3000);
  loads.left(machine, readFile('/p/a.ts'), 'c2');
  pass(200);
  loads.answered(content(path, { times: { accessMs: 10, readMs: 40 } }));
  loads.drawn(fileLoad(path));
  paint();
  expect(records()).toMatchObject([{ connectMs: 3000, restMs: 150, durationMs: 3200 }]);
});

it('says when the read failed', () => {
  const { loads, write } = setup();
  loads.begin(fileLoad('/a.ts'), 'file', '/a.ts');
  loads.answered(content('/a.ts', {}, { error: 'The machine is offline' }));
  loads.drawn(fileLoad('/a.ts'));
  paint();
  const [[level, , data]] = write.mock.calls;
  expect([level, data.result]).toEqual(['warn', 'failed']);
  expect(JSON.stringify(data)).not.toContain('offline');
});

it.each([
  [
    'a clock that stood still',
    () => {
      wall += 3_600_000;
    },
  ],
  [
    'a clock that went on',
    () => {
      now += 3_600_000;
      wall += 3_600_000;
    },
  ],
])('gives no duration after a sleep, with %s', (_name, sleep) => {
  const { loads, records } = setup();
  loads.begin(fileLoad('/a.ts'), 'file', '/a.ts');
  pass(100);
  sleep();
  // The answer can be handled before any timer.
  loads.answered(content('/a.ts'));
  loads.drawn(fileLoad('/a.ts'));
  paint();
  expect(records()).toEqual([
    { message: 'abandoned', kind: 'text', where: 'here', via: 'pipe', why: 'paused' },
  ]);
});

it('gives up on an answer that never comes', () => {
  const { loads, records } = setup();
  loads.begin(fileLoad('/a.ts'), 'file', '/a.ts');
  pass(200_000);
  expect(records()).toMatchObject([{ message: 'abandoned', why: 'no-answer' }]);
  expect(records()[0].durationMs).toBeLessThan(122_000);
  expect(vi.getTimerCount()).toBe(0);
});

it('counts nothing in a hidden window', () => {
  const { loads, write } = setup();
  loads.begin(fileLoad('/a.ts'), 'file', '/a.ts');
  loads.drop();
  hidden = true;
  loads.begin(fileLoad('/b.ts'), 'file', '/b.ts');
  loads.answered(content('/a.ts'));
  loads.drawn(fileLoad('/a.ts'));
  loads.drawn(fileLoad('/b.ts'));
  paint();
  expect(write).not.toHaveBeenCalled();
});

it('takes a check on the side for no answer', () => {
  const { loads, records } = setup();
  loads.begin(fileLoad('/a.ts'), 'file', '/a.ts');
  loads.answered(content('/a.ts', { requestId: 4 }));
  pass(100);
  loads.answered(content('/a.ts'));
  loads.drawn(fileLoad('/a.ts'));
  paint();
  expect(records()).toMatchObject([{ waitMs: 100 }]);
});

it('sums up fast folders of this computer, and writes each one of another', () => {
  const { loads, writeSum, records } = setup();
  for (const folder of ['/p', at('/p')]) {
    loads.begin(folderLoad(folder), 'folder', folder);
    loads.left(machine, { type: 'readDir', path: '/p' }, 'c1');
    pass(100);
    loads.answered({ type: 'dirEntries', path: folder, entries: [] });
    loads.drawn(folderLoad(folder));
    paint();
  }
  expect(records()).toMatchObject([{ kind: 'folder', where: 'other', durationMs: 100 }]);
  loads.close();
  expect(writeSum).toHaveBeenCalledWith({
    kind: 'folder',
    count: 1,
    medianMs: 100,
    longestMs: 100,
  });
});

it('names the connection of a terminal, which has no read', () => {
  const { loads, records } = setup();
  const id = at('one');
  loads.begin(terminalLoad(id), 'terminal', id);
  pass(100);
  loads.left(machine, { type: 'term:start', sessionId: 'one', cols: 80, rows: 24 }, 'c9');
  pass(400);
  loads.answered({ type: 'term:data', sessionId: id, data: 'hi' });
  loads.drawn(terminalLoad(id));
  paint();
  expect(records()).toMatchObject([{ connectMs: 100, attachMs: 400, connectionId: 'c9' }]);
  expect(records()[0]).not.toHaveProperty('waitMs');
});

it('waits for the last repository of a Changes list', () => {
  const { loads, records } = setup();
  loads.begin(changesLoad('one'), 'changes', 'one');
  for (const readMs of [50, 280]) {
    pass(100);
    const times = { accessMs: 0, readMs };
    loads.answered({ type: 'repoDelta', sessionId: 'one', full: false, repos: {}, times });
  }
  loads.drawn(changesLoad('one'));
  paint();
  expect(records()).toMatchObject([{ kind: 'changes', readMs: 280, durationMs: 200 }]);
});

it('keeps the staged and the whole diff of a file apart', () => {
  const { loads, records } = setup();
  loads.begin(diffLoad('/a.ts', { side: 'index' }), 'diff', '/a.ts');
  loads.answered({ type: 'fileDiff', doc: { path: '/a.ts', head: '', work: '', binary: false } });
  loads.drawn(diffLoad('/a.ts', {}));
  paint();
  expect(records()).toEqual([]);
});

it('follows an agent from the click to its terminal', () => {
  const { loads, records } = setup();
  const id = at('one');
  loads.begin(sessionLoad(id), 'session', id);
  pass(1500);
  loads.begin(sessionLoad(id), 'session', id, terminalLoad(id));
  loads.begin(terminalLoad(id), 'terminal', id);
  pass(100);
  loads.left(machine, { type: 'term:start', sessionId: 'one', cols: 80, rows: 24 }, 'c9');
  pass(300);
  loads.answered({ type: 'term:data', sessionId: id, data: 'hi' });
  loads.drawn(terminalLoad(id));
  pass(20);
  paint();
  const parts = { connectMs: 100, attachMs: 300, drawMs: 20 };
  expect(records()).toMatchObject([
    { kind: 'session', arriveMs: 1500, ...parts, durationMs: 1920 },
    { kind: 'terminal', ...parts, durationMs: 420 },
  ]);
});

it('says that an agent was there already', () => {
  const { loads, records } = setup();
  loads.begin(sessionLoad('one'), 'session', 'one', terminalLoad('one'));
  loads.drawn(terminalLoad('one'));
  pass(16);
  paint();
  expect(records()).toMatchObject([{ kind: 'session', cached: true, durationMs: 16 }]);
});

it('counts the time before an agent here arrived only once', () => {
  const { loads, records } = setup();
  loads.begin(sessionLoad('one'), 'session', 'one');
  pass(500);
  loads.begin(sessionLoad('one'), 'session', 'one', terminalLoad('one'));
  pass(100);
  loads.answered({ type: 'term:data', sessionId: 'one', data: 'hi' });
  loads.drawn(terminalLoad('one'));
  paint();
  expect(records()).toMatchObject([{ arriveMs: 500, attachMs: 100, drawMs: 0, durationMs: 600 }]);
});

it('follows an agent to another tab, and forgets one that is open', () => {
  const { loads, records } = setup();
  loads.begin(sessionLoad('one'), 'session', 'one', fileLoad('/old.ts'));
  loads.follow(sessionLoad('one'), terminalLoad('one'));
  loads.drawn(fileLoad('/old.ts'));
  paint();
  expect(records()).toEqual([]);
  pass(30);
  loads.drawn(terminalLoad('one'));
  paint();
  loads.follow(sessionLoad('one'), fileLoad('/new.ts'));
  loads.drawn(fileLoad('/new.ts'));
  paint();
  expect(records()).toMatchObject([{ kind: 'session', durationMs: 30 }]);
});

it('says that something came and could not be shown', () => {
  const { loads, write } = setup();
  loads.begin(fileLoad('/a.png'), 'file', '/a.png');
  loads.answered(content('/a.png', {}, { image: { mime: 'image/png', dataUrl: '', bytes: 3 } }));
  loads.drawn(fileLoad('/a.png'), true);
  paint();
  expect(write).toHaveBeenCalledExactlyOnceWith(
    'warn',
    'opened',
    expect.objectContaining({ kind: 'image', result: 'failed' }),
    undefined,
  );
});

it('takes an agent as arrived the first time it was there', () => {
  const { loads, records } = setup();
  loads.begin(sessionLoad('one'), 'session', 'one');
  pass(500);
  loads.begin(sessionLoad('one'), 'session', 'one', terminalLoad('one'));
  pass(200);
  loads.begin(sessionLoad('one'), 'session', 'one', terminalLoad('one'));
  loads.answered({ type: 'term:data', sessionId: 'one', data: 'hi' });
  loads.drawn(terminalLoad('one'));
  paint();
  expect(records()).toMatchObject([{ arriveMs: 500, attachMs: 200, durationMs: 700 }]);
});
