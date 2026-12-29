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
  void search(request('sam'), undefined, 'sam');
  void search(request('alex'), undefined, 'alex');
  expect(started).toEqual(['sam']);
  void search(request('here'));
  expect(started).toEqual(['sam', 'here']);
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
