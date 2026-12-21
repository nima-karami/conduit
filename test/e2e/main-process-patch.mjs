import { deserialize } from 'node:v8';

/**
 * Playwright 1.63 passes the handle callback's promise straight to V8, which holds it
 * weakly. Keep each call alive through the inspector's reaction, even across overlapping
 * reads. An object handle's jsonValue would issue another unrooted awaitPromise.
 */
export async function evaluateMain(app, fn, arg, patch = false) {
  const handle = await app.evaluateHandle(
    (electron, { source, arg, patch }) => {
      const run = Function('electron', 'arg', `return (${source})(electron, arg);`);
      const value = run(electron, arg);
      if (patch && typeof value?.then === 'function')
        throw new Error('Main-process patches must be synchronous');
      // V8's wire format preserves undefined, special numbers and typed arrays in a primitive handle.
      const result = Promise.resolve(patch ? undefined : value).then((data) =>
        process.getBuiltinModule('node:v8').serialize(data).toString('base64'),
      );
      globalThis.__conduitMainResults ??= new Set();
      const roots = globalThis.__conduitMainResults;
      roots.add(result);
      const release = () => setImmediate(() => roots.delete(result));
      result.then(release, release);
      return result;
    },
    { source: String(fn), arg, patch },
  );
  try {
    return deserialize(Buffer.from(await handle.jsonValue(), 'base64'));
  } finally {
    await handle.dispose();
  }
}

/** Fixtures can return live Electron objects, so only transfer their acknowledgement. */
export function patchMain(app, patch, arg) {
  return evaluateMain(app, patch, arg, true);
}
