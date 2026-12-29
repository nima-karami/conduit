import { beforeEach, expect, it, vi } from 'vitest';
import { createRegexSearch } from './content-search-runner';

const started: string[] = [];
vi.mock('node:worker_threads', () => ({
  Worker: class {
    constructor(_: string, { workerData }: { workerData: { root: string } }) {
      started.push(workerData.root);
    }
    on() {}
    terminate = async () => {};
  },
}));
beforeEach(() => {
  started.length = 0;
  vi.useFakeTimers();
  return () => {
    vi.runAllTimers();
    vi.useRealTimers();
  };
});

const request = (root: string) => ({ root, query: { text: 'x', regex: true } });

it('keeps a worker for the person at this computer, however many search from elsewhere', () => {
  const search = createRegexSearch();
  for (const person of ['sam', 'alex', 'kim']) void search(request(person), undefined, person);
  expect(started).toEqual(['sam', 'alex']);
  void search(request('here'));
  expect(started).toEqual(['sam', 'alex', 'here']);
});

it('gives one person elsewhere one worker, so that their slow search holds nobody else', () => {
  const search = createRegexSearch();
  void search(request('first'), undefined, 'sam');
  void search(request('second'), undefined, 'sam');
  expect(started).toEqual(['first']);
  void search(request('other'), undefined, 'alex');
  expect(started).toEqual(['first', 'other']);
});

it('does not count those waiting from elsewhere against the person at this computer', async () => {
  const search = createRegexSearch();
  for (const person of ['a', 'b', 'c', 'd', 'e'])
    for (let n = 0; n < 2; n++) void search(request(person), undefined, person);
  void search(request('one'));
  const two = search(request('two'));
  const answered = vi.fn();
  void two.then(answered);
  await Promise.resolve();
  expect(answered).not.toHaveBeenCalled();
});
