import type { WorkbenchHoldPoint } from '@conduit/workspace/contracts/server-protocol';
import type { BackgroundRefreshState } from '@conduit/workspace/workbench/repo-refresh-scheduler';
import { z } from 'zod';
import { createCounts } from './fixture-counts';
import { parsed } from './part';

const params = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('observe'), root: z.string().min(1) }),
  z.strictObject({
    op: z.literal('counts'),
    root: z.string().min(1),
    folders: z.array(z.string()).optional(),
  }),
  z.strictObject({ op: z.literal('resetCounts') }),
  z.strictObject({
    op: z.enum(['hold', 'release', 'heldCount']),
    at: z.enum(['index', 'closure', 'scan', 'topup']),
  }),
  z.strictObject({ op: z.literal('indexState') }),
  z.strictObject({ op: z.literal('backgroundRepoRefresh'), id: z.string(), root: z.string() }),
]);

export interface ProjectInspection {
  roots(): string[];
  refresh(
    id: string,
    root: string,
  ): { visible: boolean; scanDeferred: boolean; scheduler: BackgroundRefreshState | null };
}
export type Pause = (at: WorkbenchHoldPoint) => Promise<void>;

/** Holds belong to the test connection so that losing it cannot leave the engine parked. */
export function createInspection() {
  let counts: ReturnType<typeof createCounts> | undefined;
  const holds = new Map<WorkbenchHoldPoint, Array<() => void>>();
  const projects = new Map<string, ProjectInspection>();
  function release(at: WorkbenchHoldPoint) {
    const waiters = holds.get(at);
    holds.delete(at);
    for (const resume of waiters ?? []) resume();
  }
  return {
    projects,
    pause(at: WorkbenchHoldPoint): Promise<void> {
      const waiting = holds.get(at);
      return waiting ? new Promise<void>((resolve) => waiting.push(resolve)) : Promise.resolve();
    },
    handle(raw: unknown) {
      const m = parsed(params, raw);
      switch (m.op) {
        case 'observe':
          counts?.close();
          counts = createCounts(m.root);
          return {};
        case 'counts':
          if (!counts) throw new Error('No fixture selected');
          return counts.read(m.root, m.folders ?? []);
        case 'resetCounts':
          counts?.reset();
          return {};
        case 'hold':
          if (!holds.has(m.at)) holds.set(m.at, []);
          return {};
        case 'release':
          release(m.at);
          return {};
        case 'heldCount':
          return holds.get(m.at)?.length ?? 0;
        case 'indexState': {
          const roots = new Map<string, number[]>();
          for (const [client, project] of projects)
            for (const root of project.roots())
              roots.set(root, [...(roots.get(root) ?? []), Number(client)]);
          return [...roots].map(([root, windows]) => ({ root, windows }));
        }
        case 'backgroundRepoRefresh': {
          const states = [...projects.values()].map((p) => p.refresh(m.id, m.root));
          return {
            visible: states.some((s) => s.visible),
            scanDeferred: states.some((s) => s.scanDeferred),
            scheduler: states.find((s) => s.scheduler)?.scheduler ?? null,
          };
        }
      }
    },
    close() {
      for (const at of holds.keys()) release(at);
      counts?.close();
      projects.clear();
    },
  };
}
