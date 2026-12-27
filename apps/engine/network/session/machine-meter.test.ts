import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { createMachineMeter } from './machine-meter';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const memory = { used: 3, total: 8 };

function setup(running: string[] = []) {
  const from = Date.now();
  let busy = 0.25;
  const processors = vi.fn(() => {
    const total = 1000 + Date.now() - from;
    return { idle: total * (1 - busy), total };
  });
  const readMemory = vi.fn(async (): Promise<typeof memory | null> => memory);
  const capacity = vi.fn(() => ({ processors: 4, memory: 8, arch: 'x64' }));
  const meter = createMachineMeter(() => running, { processors, memory: readMemory, capacity });
  onTestFinished(() => meter.close());
  return {
    meter,
    processors,
    readMemory,
    capacity,
    running,
    setBusy(share: number) {
      busy = share;
    },
  };
}

it('reads the processors every minute while no agent runs, and every 10 seconds while one does', async () => {
  const { processors, running } = setup();
  expect(processors).toHaveBeenCalledTimes(1);
  await pass(59_000);
  expect(processors).toHaveBeenCalledTimes(1);
  await pass(1000);
  expect(processors).toHaveBeenCalledTimes(2);
  running.push('a');
  await pass(60_000);
  expect(processors).toHaveBeenCalledTimes(8);
  running.pop();
  await pass(60_000);
  expect(processors).toHaveBeenCalledTimes(9);
});

it('reads no memory while nobody asks', async () => {
  const { meter, readMemory } = setup(['a']);
  await pass(10 * 60_000);
  expect(readMemory).not.toHaveBeenCalled();
  await meter.load();
  expect(readMemory).toHaveBeenCalledOnce();
});

it('answers at once from its history', async () => {
  const { meter } = setup(['a']);
  await pass(20_000);
  expect(await meter.load()).toEqual({
    processor: 25,
    processorRecent: 25,
    memoryUsed: 3,
    memoryTotal: 8,
    starting: 0,
  });
});

it('takes a second when it has only one reading, and one measurement serves everyone who asks', async () => {
  const { meter, processors, readMemory } = setup();
  const done = vi.fn();
  void meter.load().then(done);
  void meter.load().then(done);
  await pass(999);
  expect(done).not.toHaveBeenCalled();
  await pass(1);
  expect(done).toHaveBeenCalledTimes(2);
  expect(processors).toHaveBeenCalledTimes(2);
  expect(readMemory).toHaveBeenCalledOnce();
});

it('reads again only when the last reading is older than 2 seconds', async () => {
  const { meter, processors } = setup(['a']);
  await pass(20_000);
  await pass(2000);
  await meter.load();
  expect(processors).toHaveBeenCalledTimes(3);
  await pass(1);
  await meter.load();
  expect(processors).toHaveBeenCalledTimes(4);
});

it('measures anew after the machine slept', async () => {
  const { meter } = setup(['a']);
  await pass(20_000);
  vi.setSystemTime(Date.now() + 60 * 60_000);
  const done = vi.fn();
  void meter.load().then(done);
  await pass(0);
  expect(done).not.toHaveBeenCalled();
  await pass(1000);
  expect(done).toHaveBeenCalledWith(expect.objectContaining({ processorRecent: 25 }));
});

it('counts an agent as starting for 2 minutes, or until it ends', async () => {
  const { meter, running } = setup();
  const starting = async () => {
    const load = meter.load();
    await pass(1000);
    return (await load)?.starting;
  };
  running.push('a', 'b', 'old');
  meter.agentStarted('a');
  meter.agentStarted('b');
  expect(await starting()).toBe(2);
  meter.agentStarted('b');
  expect(await starting()).toBe(2);
  running.splice(1, 1);
  expect(await starting()).toBe(1);
  await pass(110_000);
  expect(await starting()).toBe(1);
  await pass(10_000);
  expect(await starting()).toBe(0);
});

it('has no numbers when the system can’t be read, and tries again when asked again', async () => {
  const { meter, processors, readMemory, capacity } = setup(['a']);
  await pass(10_000);
  readMemory.mockResolvedValueOnce(null);
  expect(await meter.load()).toBeNull();
  readMemory.mockRejectedValueOnce(new Error('no'));
  expect(await meter.load()).toBeNull();
  capacity.mockImplementationOnce(() => {
    throw new Error('no');
  });
  expect(meter.capacity()).toBeNull();
  processors.mockImplementationOnce(() => {
    throw new Error('no');
  });
  await pass(10_000);
  expect(await meter.load()).not.toBeNull();
});

it('stops when it closes, also in the middle of a measurement', async () => {
  const { meter, processors } = setup(['a']);
  const load = meter.load();
  meter.close();
  expect(await load).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
  expect(await meter.load()).toBeNull();
  expect(processors).toHaveBeenCalledOnce();
});
