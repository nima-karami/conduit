import { emptyPolicyUi } from '@conduit/workspace/conduit-mcp/ui-types';
import { vi } from 'vitest';
import type { ConfigDeps } from './config-service';

export function fakeConfigDeps() {
  const home = { path: '/home/test', prefix: '~' as const };
  const waiting: (() => void)[] = [];
  const deps = {
    settings: { remoteView: () => ({ error: 'unavailable' }), setChecked: vi.fn() },
    files: { read: vi.fn(), write: vi.fn() },
    reloadAgents: vi.fn(),
    launchers: {
      list: vi.fn(() => ({ launchers: [], agents: [] })),
      addCustom: () => ({ ok: true, id: 'new' }),
    },
    setup: {
      status: () => ({ home, clis: [], attention: [] }),
      plan: () => ({ id: 'plan', home, permissions: [], entries: [] }),
      apply: () => [],
    },
    rules: { view: () => null, review: vi.fn(), saveAssignment: vi.fn() },
    policy: {
      view: vi.fn(() => ({ rev: 'policy', policy: emptyPolicyUi() })),
      review: vi.fn(() => ({ ok: true as const, losesAccess: false })),
      save: vi.fn(() => ({ ok: true as const })),
      reviewBatch: vi.fn(() => ({ ok: false as const, error: 'read-only' as const })),
      saveBatch: vi.fn(() => ({ ok: false as const, error: 'read-only' as const })),
      retry: vi.fn(() => ({ ok: true as const })),
      revoke: vi.fn(() => ({ ok: true as const })),
    },
    activity: () => ({ rows: [], next: null, writable: true, error: null }),
    audit: vi.fn(),
    log: vi.fn(),
    setTimer(run) {
      waiting.push(run);
      return () => {};
    },
  } satisfies ConfigDeps;
  const flush = () => {
    for (const run of waiting.splice(0)) run();
  };
  return { deps, flush };
}
