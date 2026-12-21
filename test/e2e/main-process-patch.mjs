// Electron and the test runner can use incompatible V8 serialization versions.
// Wrapping every array once reserves [] for undefined, even inside arrays and objects.
function decode(value) {
  if (Array.isArray(value)) return value[0]?.map(decode);
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) value[key] = decode(value[key]);
  }
  return value;
}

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
      const ancestors = new Set();
      function encode(data) {
        if (data === undefined) return [];
        if (data === null || typeof data === 'string' || typeof data === 'boolean') return data;
        if (typeof data === 'number') {
          if (Number.isFinite(data) && !Object.is(data, -0)) return data;
          throw new TypeError(`evaluateMain cannot return ${Object.is(data, -0) ? '-0' : data}`);
        }
        if (typeof data !== 'object') {
          const type = typeof data === 'bigint' ? 'BigInt' : typeof data;
          throw new TypeError(`evaluateMain cannot return ${type}`);
        }
        if (ancestors.has(data)) throw new TypeError('evaluateMain cannot return a cyclic object');
        const array = Array.isArray(data);
        const prototype = Object.getPrototypeOf(data);
        if (!array && prototype !== null && prototype !== Object.prototype)
          throw new TypeError(`evaluateMain cannot return ${prototype.constructor.name}`);
        ancestors.add(data);
        const encoded = array
          ? [Array.from(data, encode)]
          : Object.fromEntries(Object.entries(data).map(([key, item]) => [key, encode(item)]));
        ancestors.delete(data);
        return encoded;
      }
      const result = Promise.resolve(patch ? undefined : value).then((data) =>
        JSON.stringify(encode(data)),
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
    return decode(JSON.parse(await handle.jsonValue()));
  } finally {
    await handle.dispose();
  }
}

/** Fixtures can return live Electron objects, so only transfer their acknowledgement. */
export function patchMain(app, patch, arg) {
  return evaluateMain(app, patch, arg, true);
}
