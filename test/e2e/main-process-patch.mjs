/** Install a synchronous fixture in Electron main without awaiting a disposable inspector promise. */
export async function patchMain(app, patch, arg) {
  const handle = await app.evaluateHandle(
    (electron, { source, arg }) => {
      const install = Function('electron', 'arg', `return (${source})(electron, arg);`);
      const result = install(electron, arg);
      if (typeof result?.then === 'function')
        throw new Error('Main-process patches must be synchronous');
      // Playwright's by-value path can introduce a second promise. The handle path lets V8 await
      // this process-owned promise directly instead of wrapping an unrooted undefined result.
      globalThis.__conduitMainPatchAcknowledgement ??= Promise.resolve();
      return globalThis.__conduitMainPatchAcknowledgement;
    },
    { source: String(patch), arg },
  );
  await handle.dispose();
}
