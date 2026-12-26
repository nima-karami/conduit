/** Submit an already chosen full assignment; any native review must be supplied explicitly. */
export async function saveAssignmentPage(page, point, assignment, expectedToken, nativeReview) {
  return page.evaluate(
    ({ point, assignment, expectedToken, nativeReview }) =>
      new Promise((resolve, reject) => {
        window.__policyReq = (window.__policyReq ?? 900_000) + 1;
        const requestId = window.__policyReq;
        const timer = setTimeout(() => {
          off();
          reject(new Error('mcp:saveAssignment timed out'));
        }, 10_000);
        const off = window.agentDeck.subscribe((m) => {
          if (m.type !== 'mcp:policyEditResult' || m.requestId !== requestId) return;
          clearTimeout(timer);
          off();
          resolve(m.result);
        });
        window.agentDeck.post({
          type: 'mcp:saveAssignment',
          requestId,
          point,
          assignment,
          expectedToken,
          ...(nativeReview === undefined ? {} : { nativeReview }),
        });
      }),
    { point, assignment, expectedToken, nativeReview },
  );
}

let projectionModule;

/** Build a fixture assignment with the same legacy-to-assignment projection used by the host. */
export async function projectedAssignment(policy, point, lower, tool, patch) {
  projectionModule ??= (async () => {
    const { build } = await import('esbuild');
    const { fileURLToPath } = await import('node:url');
    const entry = fileURLToPath(
      new URL('../../../packages/workspace/conduit-mcp/policy-projection.ts', import.meta.url),
    );
    const output = await build({
      entryPoints: [entry],
      bundle: true,
      platform: 'node',
      format: 'esm',
      write: false,
    });
    return import(
      `data:text/javascript;base64,${Buffer.from(output.outputFiles[0].contents).toString('base64')}`
    );
  })();
  const module = await projectionModule;
  const key = (p) =>
    p.kind === 'default' ? 'default' : `${p.kind}:${p.sessionId ?? p.machineId ?? p.cli}`;
  return module.applyLegacyPatch(
    {
      profiles: policy.profiles,
      assignments: new Map(policy.assignments.map((entry) => [key(entry.point), entry.assignment])),
      grants: [],
      overrides: [],
      sessionDenials: [],
      failClosed: false,
    },
    point,
    lower,
    tool,
    patch,
  );
}
