import { log } from '../log';
import { workerUrl } from '../worker-url';

let ready: Promise<void> | null = null;
/** A worker that says nothing for this long never will, and the panels must not wait for it for good. */
const SILENT_MS = 15_000;

/**
 * When the graphics card has drawn the page and has the panels' shader compiled. Until then
 * `createRenderer` stops the page for as long as the card is busy: on a Mac that starts Conduit
 * for the first time that is all the shaders of the first picture. So a worker waits instead.
 * It never fails: where a worker can't start or draw, `createRenderer` finds out what is wrong.
 */
export function gpuReady(): Promise<void> {
  ready ??= new Promise((resolve) => {
    if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') return resolve();
    const start = () => {
      let worker: Worker;
      try {
        worker = new Worker(workerUrl('gpu.worker.js'));
      } catch (error) {
        log.warn('renderer', 'no worker for the graphics card', { error });
        return resolve();
      }
      const end = () => {
        clearTimeout(silent);
        worker.terminate();
        resolve();
      };
      const silent = setTimeout(end, SILENT_MS);
      worker.onmessage = end;
      worker.onerror = end;
    };
    // The second frame comes after the first is on its way to the card, and the worker queues up behind it.
    requestAnimationFrame(() => requestAnimationFrame(start));
  });
  return ready;
}
