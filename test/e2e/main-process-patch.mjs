/** Install a synchronous fixture in Electron main without awaiting a disposable inspector promise. */
export async function patchMain(app, patch, arg) {
  const handle = await app.evaluateHandle(
    (electron, { source, arg }) => {
      const install = Function('electron', 'arg', `return (${source})(electron, arg);`);
      const result = install(electron, arg);
      if (typeof result?.then === 'function')
        throw new Error('Main-process patches must be synchronous');
      // Playwright 1.63.0's handle path passes this promise to V8 directly. Later versions can
      // wrap even handle results in a second, unrooted promise. The loader enforces the pin.
      globalThis.__conduitMainPatchAcknowledgement ??= Promise.resolve();
      return globalThis.__conduitMainPatchAcknowledgement;
    },
    { source: String(patch), arg },
  );
  await handle.dispose();
}
