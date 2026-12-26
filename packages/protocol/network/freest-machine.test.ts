import { expect, it } from 'vitest';
import { type Candidate, freestMachine } from './freest-machine';

const GB = 1024 ** 3;
const load = (processor: number, memoryUsed = 4, memoryTotal = 16) => ({
  processor,
  processorRecent: processor,
  starting: 0,
  memoryUsed: memoryUsed * GB,
  memoryTotal: memoryTotal * GB,
});
const one = (name: string, over: Partial<Candidate> = {}): Candidate => ({
  id: name,
  name,
  capacity: { processors: 8, memory: 16 * GB, arch: 'x64' },
  load: load(10),
  running: 0,
  ...over,
});
const pick = (...candidates: Candidate[]) => freestMachine(candidates)?.name;

it('leaves out a machine without numbers while another has them', () => {
  expect(pick(one('old', { load: null }), one('busy', { load: load(99) }))).toBe('busy');
});

it('puts a machine above 85% memory after the rest, and 85% with the rest', () => {
  expect(pick(one('full', { load: load(1, 86, 100) }), one('b', { load: load(90) }))).toBe('b');
  expect(pick(one('at', { load: load(1, 85, 100) }), one('b', { load: load(90) }))).toBe('at');
});

it('takes the most free processors, then the most free memory', () => {
  expect(pick(one('a', { load: load(30) }), one('b', { load: load(20, 12) }))).toBe('b');
  expect(pick(one('a', { load: load(20, 4, 16) }), one('b', { load: load(20, 4, 32) }))).toBe('b');
});

it('counts free processors, not the percentage', () => {
  const big = { processors: 32, memory: 16 * GB, arch: 'x64' };
  expect(pick(one('small', { load: load(5) }), one('big', { load: load(50), capacity: big }))).toBe(
    'big',
  );
});

it('is not taken in by a quiet moment on a busy machine', () => {
  const quiet = { ...load(2), processorRecent: 80 };
  expect(pick(one('a', { load: quiet }), one('b', { load: load(40) }))).toBe('b');
});

it('spreads agents that start together', () => {
  const started = (starting: number) => ({ ...load(10), starting });
  expect(pick(one('a', { load: started(1) }), one('b', { load: started(0) }))).toBe('b');
  expect(
    pick(one('a', { load: { ...load(1, 13), starting: 2 } }), one('b', { load: load(90) })),
  ).toBe('b');
});

it('then takes the fewest agents, the name and the id', () => {
  expect(pick(one('a', { running: 2 }), one('b', { running: 1 }))).toBe('b');
  expect(pick(one('Cloud 10'), one('Cloud 2'))).toBe('Cloud 2');
  expect(freestMachine([one('a', { id: 'z' }), one('a', { id: 'b' })])?.id).toBe('b');
});

it('goes by agents and name when nobody has numbers', () => {
  expect(pick(one('a', { load: null, running: 1 }), one('b', { load: null }))).toBe('b');
});

it('can pick this computer', () => {
  expect(freestMachine([one('far'), one('This', { id: null, load: load(1) })])?.id).toBeNull();
});

it('picks nothing from nothing', () => {
  expect(freestMachine([])).toBeUndefined();
});
