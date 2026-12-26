import path from 'node:path';
import { createUnfinishedMoves } from '@conduit/workspace/workbench/unfinished-moves';
import { vi } from 'vitest';
import { fakeConfigDeps } from './config/config-deps.fake';
import { createConfigService } from './config/config-service';
import { createLinksReplaced } from './config/links-replaced';
import type { HostDeps } from './host';
import { createPreviewTokens } from './preview/confine';

/** What a host needs beside its access and its sessions, all of it below `base`. */
export const hostDeps = (base: string): Omit<HostDeps, 'access' | 'machine' | 'sessions'> => ({
  shown: { read: () => ({ sessions: [], agents: [], projects: [] }), onChanged: () => () => {} },
  userData: path.join(base, 'profile'),
  folders: () => {
    const no = async () => ({ ok: false as const, error: 'denied' as const });
    return { list: no, recent: no, details: no, search: no, create: no, async cancelSearch() {} };
  },
  trash: vi.fn(async () => {}),
  suspect: vi.fn(),
  editSession: vi.fn(async () => ({ ok: true })),
  projectOfSpace: async () => null,
  answerAsk: vi.fn(async () => true),
  askTargets: () => [],
  moves: createUnfinishedMoves(path.join(base, 'unfinished-moves')),
  tokens: createPreviewTokens(Buffer.alloc(32, 1)),
  mcpState: null,
  permissions: { run: vi.fn(), subscribe: () => () => {} },
  config: createConfigService(fakeConfigDeps().deps),
  library: null,
  links: createLinksReplaced(path.join(base, 'links-replaced.json')),
  person: async () => null,
  log: { info: vi.fn() },
});
