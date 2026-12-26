import { channel } from 'node:diagnostics_channel';
import { z } from 'zod';

const git = channel('conduit.git');
const watch = channel('conduit.watch');
const start = z.strictObject({
  open: z.boolean(),
  folder: z.string(),
  command: z.enum(['status', 'otherStatus', 'numstat', 'listing', 'other']),
});
const watched = z.strictObject({ folder: z.string(), open: z.boolean() });
const key = (s: string) => s.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
const inside = (folder: string, root: string) => folder === root || folder.startsWith(`${root}/`);

/** A test can count work in its own fixture without seeing filenames, arguments, or the environment. */
export function createCounts(fixture: string) {
  const scope = key(fixture);
  const live = new Map<string, number>();
  const maxWatches = new Map<string, number>();
  const watching = new Map<string, number>();
  const opens = new Map<string, number>();
  let active = 0,
    peak = 0;
  const calls: Array<{ folder: string; at: number; command: z.infer<typeof start>['command'] }> =
    [];
  function onGit(data: unknown) {
    const event = start.safeParse(data);
    if (!event.success) return;
    const folder = key(event.data.folder);
    if (!inside(folder, scope)) return;
    if (!event.data.open) {
      active = Math.max(0, active - 1);
      return;
    }
    peak = Math.max(peak, ++active);
    calls.push({ folder, at: Date.now(), command: event.data.command });
    if (calls.length > 200000) calls.shift();
  }
  function onWatch(data: unknown) {
    const event = watched.safeParse(data);
    if (!event.success) return;
    const folder = key(event.data.folder);
    if (!inside(folder, scope)) return;
    for (let dir = folder; inside(dir, scope); ) {
      const count = Math.max(0, (watching.get(dir) ?? 0) + (event.data.open ? 1 : -1));
      watching.set(dir, count);
      maxWatches.set(dir, Math.max(count, maxWatches.get(dir) ?? 0));
      if (dir === scope) break;
      dir = dir.slice(0, dir.lastIndexOf('/'));
    }
    if (event.data.open) opens.set(folder, (opens.get(folder) ?? 0) + 1);
    live.set(folder, Math.max(0, (live.get(folder) ?? 0) + (event.data.open ? 1 : -1)));
  }
  git.subscribe(onGit);
  watch.subscribe(onWatch);
  return {
    read(root: string, folders: string[]) {
      const target = key(root);
      const dirs = new Map(folders.map((f, i) => [key(f), i]));
      const relevant = calls.filter((c) => inside(c.folder, target));
      const sum = (all: Map<string, number>, include: (p: string) => boolean) =>
        [...all].reduce((n, [p, v]) => n + (inside(p, target) && include(p) ? v : 0), 0);
      const project = (p: string) => !p.split('/').includes('.conduit');
      return {
        peak,
        maxWatches: maxWatches.get(target) ?? 0,
        live: sum(live, project),
        opens: sum(opens, project),
        direct: live.get(target) ?? 0,
        gitDir: sum(live, (p) => inside(p, `${target}/.git`)),
        git: relevant.length,
        status: relevant.filter((c) => c.command === 'status' || c.command === 'otherStatus')
          .length,
        samples: relevant.map((c) => ({
          at: c.at,
          dir: dirs.get(c.folder) ?? -1,
          command: c.command,
        })),
      };
    },
    reset() {
      calls.length = 0;
      peak = active;
      maxWatches.clear();
      for (const [dir, n] of watching) maxWatches.set(dir, n);
    },
    close() {
      git.unsubscribe(onGit);
      watch.unsubscribe(onWatch);
    },
  };
}
