import * as fs from 'node:fs';
import { Worker } from 'node:worker_threads';
import {
  type Bridge,
  createSharedWatches,
  DRAIN_MS,
  type HelperEvents,
  type Place,
  type PlaceEvent,
} from './shared-watches';

/**
 * On a Mac all `fs.watch` of one thread share one system stream. Each one that opens or closes ends that
 * stream and starts another "from now", so all others lose what was not delivered yet, about 50 ms, and
 * nobody is told (libuv, src/unix/fsevents.c). So the watches live in a thread that opens them once.
 *
 * Closing waits until the new stream runs, opening doesn't: closing one more tells that all are live.
 * Source text, because a file of its own would have to be shipped beside every program that watches.
 */
/** Always there, unlike the program's own folder, which an update can move or delete. */
const PROBE = '/';
const HELPER = `
const { parentPort, workerData } = require('node:worker_threads');
const fs = require('node:fs');
let batch = [];
const send = () => {
  parentPort.postMessage({ events: batch });
  batch = [];
};
workerData.places.forEach(({ dir, recursive }, place) => {
  const failed = ({ code, message }) => parentPort.postMessage({ failed: place, code, message });
  try {
    fs.watch(dir, { recursive }, (event, filename) => {
      if (batch.push([place, event, filename]) === 1) setImmediate(send);
    }).on('error', failed);
  } catch (error) {
    failed(error);
  }
});
fs.watch(workerData.probe).close();
const real = ({ dir }) => {
  try {
    return fs.realpathSync.native(dir);
  } catch {
    return ''; // Gone, which its watch tells.
  }
};
parentPort.postMessage({ live: workerData.places.map(real) });
parentPort.once('message', () => setTimeout(() => process.exit(), ${DRAIN_MS}));
`;

type Message =
  | { live: string[] }
  | { events: PlaceEvent[] }
  | { failed: number; code?: string; message: string };

function startHelper(places: readonly Place[], on: HelperEvents) {
  const worker = new Worker(HELPER, {
    eval: true,
    execArgv: [],
    workerData: { places, probe: PROBE },
  });
  let reason: Error | undefined;
  // A listener for messages holds the process, so this comes after it.
  worker.on('message', (message: Message) => {
    if ('events' in message) on.events(message.events);
    else if ('live' in message) on.live(message.live);
    else
      on.failed(message.failed, Object.assign(new Error(message.message), { code: message.code }));
  });
  worker.on('error', (error) => {
    reason = error instanceof Error ? error : new Error(String(error));
  });
  worker.on('exit', () => on.ended(reason));
  worker.unref();
  return {
    finish: () => worker.postMessage('finish'),
    stop: () => void worker.terminate(),
  };
}

const bridge: Bridge = ({ dir, recursive }, event, failed) => {
  const watch = fs.watch(dir, { recursive }, event);
  watch.on('error', () => {
    watch.close();
    failed();
  });
  try {
    fs.watch(PROBE).close();
  } catch (error) {
    watch.close();
    throw error;
  }
  return watch;
};

export const macWatches = createSharedWatches(startHelper, bridge, (error) =>
  console.warn('[watch] The Mac folder watch ended and starts again.', error),
);
