import { extname, join } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { SearchResult } from '@conduit/workspace/contracts/library';
import { CloudError } from './mirror';
import type { Search } from './search-worker';

export function createSearch() {
  const workers = new Set<Worker>();
  function run(input: Search) {
    return new Promise<SearchResult>((resolve, reject) => {
      if (workers.size >= 4) throw new CloudError('limit');
      const worker = new Worker(join(__dirname, `search-worker${extname(__filename)}`), {
        workerData: { ...input, type: 'library-search' },
      });
      workers.add(worker);
      const timer = setTimeout(() => {
        resolve({ hits: [], partial: true });
        void worker.terminate();
      }, input.limits.searchMs + 500);
      worker.once('message', (result) => {
        workers.delete(worker);
        clearTimeout(timer);
        resolve(result);
      });
      worker.once('error', () => reject(new CloudError('machine_offline')));
      worker.once('exit', () => {
        workers.delete(worker);
        clearTimeout(timer);
        reject(Error('Search stopped.'));
      });
    });
  }
  return { run, close: () => Promise.all([...workers].map((w) => w.terminate())) };
}
