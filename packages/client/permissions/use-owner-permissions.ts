import type {
  OwnerPermissionCursor,
  OwnerPermissionView,
} from '@conduit/workspace/conduit-mcp/request-types';
import { useCallback, useEffect, useState } from 'react';
import type { ConduitMcpApi } from '../messages/use-conduit-mcp';

export function useOwnerPermissions(api: ConduitMcpApi, revision: unknown, enabled = true) {
  const [rows, setRows] = useState<OwnerPermissionView[]>([]);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  useEffect(() => {
    void revision;
    void attempt;
    if (!enabled) return;
    let active = true;
    const load = async () => {
      try {
        const all = await readPermissions(api.getOwnerPermissions);
        if (active) {
          setRows(all);
          setError(false);
        }
      } catch {
        if (active) setError(true);
      }
    };
    setError(false);
    void load();
    return () => {
      active = false;
    };
  }, [api.getOwnerPermissions, revision, attempt, enabled]);
  return { rows, error, retry };
}

export async function readPermissions(get: ConduitMcpApi['getOwnerPermissions']) {
  const all: OwnerPermissionView[] = [];
  for (const state of ['open', 'closed'] as const) {
    let cursor: OwnerPermissionCursor | undefined;
    do {
      const page = await get(state, cursor);
      if (!page) throw new Error('Permission list unavailable');
      all.push(...page.permissions);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
  }
  return all;
}
