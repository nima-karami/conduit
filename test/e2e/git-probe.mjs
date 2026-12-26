import { evaluateMain, patchMain } from './main-process-patch.mjs';

const fixtures = new WeakMap();
const key = (p) => p.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();

/** Both processes matter. A second Git runner in Desktop would double the engine's work. */
export async function installGitProbe(app, root, folders = [root]) {
  fixtures.set(app, { root, folders });
  await patchMain(
    app,
    (_electron, fixture) => {
      const cp = process.getBuiltinModule('child_process');
      const original = cp.execFile;
      globalThis.__desktopGit = 0;
      cp.execFile = function (file, args, options, ...rest) {
        const cwd = String(options?.cwd ?? '')
          .replaceAll('\\', '/')
          .toLowerCase();
        if (
          /(^|[\\/])git(\.exe)?$/i.test(String(file)) &&
          (cwd === fixture || cwd.startsWith(`${fixture}/`))
        )
          globalThis.__desktopGit++;
        return original.call(this, file, args, options, ...rest);
      };
    },
    key(root),
  );
  await evaluateMain(app, (_, dir) => globalThis.__conduitHold.observe(dir), root);
}

export async function resetGitProbe(app) {
  await evaluateMain(app, () => globalThis.__conduitHold.resetCounts());
}

export async function fixtureCounts(app, root = fixtures.get(app).root) {
  const { folders } = fixtures.get(app);
  return evaluateMain(
    app,
    (_, q) => {
      if (globalThis.__desktopGit) throw Error('Desktop still starts Git in the fixture');
      return globalThis.__conduitHold.counts(q.root, q.folders);
    },
    { root, folders },
  );
}

export async function readGitProbe(app) {
  const { root, folders } = fixtures.get(app);
  const { samples } = await fixtureCounts(app);
  return samples.map(({ at, dir, command }) => ({
    at,
    cwd: dir < 0 ? `${key(root)}/unknown` : key(folders[dir]),
    command,
  }));
}

export function statusCalls(calls) {
  return calls.filter((c) => c.command === 'status' || c.command === 'otherStatus');
}

export function numstatCalls(calls) {
  return calls.filter((c) => c.command === 'numstat');
}
