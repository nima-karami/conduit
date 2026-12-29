import { workerUrl } from '../worker-url';

let ready: Promise<void> | null = null;

/**
 * When the graphics card has drawn the page and has the panels' shader compiled. Until then
 * `createRenderer` stops the page for as long as the card is busy: on a Mac that starts Conduit
 * for the first time that is all the shaders of the first picture. So a worker waits instead.
 * It never fails: where a worker can't draw, `createRenderer` finds out what is wrong.
 */
export function gpuReady(): Promise<void> {
  ready ??= new Promise((resolve) => {
    if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') return resolve();
    const start = () => {
      const worker = new Worker(workerUrl('gpu.worker.js'));
      const end = () => {
        worker.terminate();
        resolve();
      };
      worker.onmessage = end;
      worker.onerror = end;
    };
    // The second frame comes after the first is on its way to the card, and the worker queues up behind it.
    requestAnimationFrame(() => requestAnimationFrame(start));
  });
  return ready;
}
