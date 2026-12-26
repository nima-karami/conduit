import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { atomicWriteFileSync } from '@conduit/workspace/atomic-write';
import {
  AGENT_CLIS,
  type AgentCli,
  BACKUP_SUFFIX,
  type McpInstallStatus,
  type UserInstallState,
} from '@conduit/workspace/conduit-mcp/install-types';
import {
  ACTIVE_SETUP_ITEMS as items,
  type SetupHome,
  type SetupItem,
  type SetupPlan,
  type SetupRequest,
  type SetupResult,
  type SetupState,
  type SetupStatus,
} from '@conduit/workspace/conduit-mcp/setup-types';
import type { McpInstall, McpInstallDeps } from '../conduit-mcp/install/install';
import { permissionTarget, setupHookTarget } from '../conduit-mcp/install/install-targets';
import { RpcFault } from '../transport/pipe';
import {
  assertFingerprint,
  fingerprint,
  readHook,
  type SetupOrigin,
  type SetupSnapshot,
  setupError,
} from './setup-items';

type ActiveSetupItem = (typeof items)[number];
type ActiveSetupPlan = Omit<SetupPlan, 'entries'> & {
  entries: (Omit<SetupPlan['entries'][number], 'item'> & { item: ActiveSetupItem })[];
};
const mcpState: Record<UserInstallState, SetupState> = {
  'not-found': 'missing',
  'not-installed': 'missing',
  installed: 'current',
  'other-conduit': 'other-conduit',
  conflict: 'foreign',
  error: 'unreadable',
};
const removable: SetupState[] = ['current', 'outdated', 'edited', 'other-conduit'];
const updatable: SetupState[] = ['missing', 'outdated', 'edited'];
const itemKey = (cli: AgentCli, item: SetupItem, file: string) => JSON.stringify([cli, item, file]);

function requestOf(value: unknown): SetupRequest {
  if (typeof value === 'object' && value !== null && 'action' in value) {
    const { action } = value;
    const cli = 'cli' in value ? value.cli : undefined;
    const item = 'item' in value ? value.item : undefined;
    if (
      (action === 'setup' || action === 'remove' || action === 'replace' || action === 'adopt') &&
      (cli === undefined || AGENT_CLIS.some((candidate) => cli === candidate)) &&
      (item === undefined || items.some((candidate) => item === candidate)) &&
      ((action !== 'adopt' && action !== 'replace') || (cli !== undefined && item !== undefined))
    ) {
      return { action, cli: cli as AgentCli | undefined, item: item as SetupItem | undefined };
    }
  }
  throw new RpcFault('invalid', 'Invalid agent setup request');
}

function plannedAction(
  state: SetupState,
  action: SetupRequest['action'],
): SetupPlan['entries'][number]['action'] {
  if (action === 'remove' && removable.includes(state)) return 'remove';
  if (action === 'setup' && updatable.includes(state))
    return state === 'missing' ? 'add' : 'update';
  if (action === 'replace' && state === 'foreign') return 'update';
  if (action === 'adopt' && state === 'other-conduit') return 'update';
  return 'skip';
}

export function createAgentSetup(
  deps: McpInstallDeps,
  mcp: McpInstall,
  warn: (message: string, data: Record<string, unknown>) => void,
) {
  const home: SetupHome = {
    path: deps.homeDir,
    prefix: deps.platform === 'win32' ? '%USERPROFILE%' : '~',
  };
  const recordFile = path.join(deps.userDataDir, 'agent-setup-installed.json');
  const readRecord = (): Map<string, SetupOrigin> => {
    try {
      const stored: unknown = JSON.parse(readFileSync(recordFile, 'utf8'));
      if (!Array.isArray(stored)) throw new Error('Invalid install record');
      const entries = new Map<string, SetupOrigin>();
      for (const entry of stored) {
        if (!Array.isArray(entry) || typeof entry[0] !== 'string') {
          throw new Error('Invalid install record entry');
        }
        const origin: unknown = entry[1];
        if (typeof origin === 'boolean') {
          entries.set(entry[0], { fileCreated: origin });
        } else if (
          typeof origin === 'object' &&
          origin !== null &&
          'fileCreated' in origin &&
          typeof origin.fileCreated === 'boolean'
        ) {
          entries.set(entry[0], {
            fileCreated: origin.fileCreated,
            hookContainerCreated:
              'hookContainerCreated' in origin && origin.hookContainerCreated === true,
          });
        } else {
          throw new Error('Invalid install record origin');
        }
      }
      return entries;
    } catch (error) {
      if (setupError(error) !== 'ENOENT')
        warn('Cannot read setup install record', { error: String(error) });
      return new Map();
    }
  };

  function snapshots(
    row: McpInstallStatus['clis'][number],
  ): Record<ActiveSetupItem, SetupSnapshot> {
    const { cli, user } = row;
    const mcpStatus = {
      ...user,
      state: user.outdated ? ('outdated' as const) : mcpState[user.state],
    };
    let mcpSnapshot: SetupSnapshot;
    try {
      const before = user.errorCode ? undefined : fingerprint(user.path);
      mcpSnapshot = {
        status: mcpStatus,
        before,
        backupPath: before ? user.path + BACKUP_SUFFIX : undefined,
        verify: before === undefined ? undefined : () => assertFingerprint(user.path, before),
      };
    } catch (error) {
      mcpSnapshot = {
        status: { state: 'unreadable', path: user.path, errorCode: setupError(error) },
      };
    }
    return {
      mcp: mcpSnapshot,
      hook: readHook(
        setupHookTarget(cli, deps),
        cli === 'codex' ? 'codex' : 'claude',
        deps.userDataDir,
      ),
    };
  }

  function status(projectPath: string | null): SetupStatus {
    const installed = readRecord();
    const attention: SetupStatus['attention'] = [];
    const clis = mcp.status(projectPath).clis.map((row) => {
      const readings = snapshots(row);
      const itemStatus = {
        mcp: readings.mcp.status,
        // Older clients expect all three keys in status.
        skill: { state: 'unsupported' as const, path: '' },
        hook: readings.hook.status,
      };
      for (const item of items) {
        const { path, state } = itemStatus[item];
        if (state !== 'current' && installed.has(itemKey(row.cli, item, path))) {
          attention.push({ cli: row.cli, item, state });
        }
      }
      return { ...row, items: itemStatus };
    });
    return { home, clis, attention };
  }

  interface Review {
    plan: ActiveSetupPlan;
    request: SetupRequest;
    targets: Map<AgentCli, Record<ActiveSetupItem, SetupSnapshot>>;
    rules: Map<AgentCli, { path: string; before: ReturnType<typeof fingerprint> }>;
    result?: SetupResult[];
  }
  const reviews = new Map<string, Review>();

  function plan(value: unknown): SetupPlan {
    const request = requestOf(value);
    const plan: ActiveSetupPlan = { id: randomUUID(), home, entries: [], permissions: [] };
    const targets: Review['targets'] = new Map();
    const rules: Review['rules'] = new Map();
    for (const row of mcp.status(null).clis) {
      if (request.cli ? request.cli !== row.cli : !row.found) continue;
      const readings = snapshots(row);
      targets.set(row.cli, readings);
      for (const item of items) {
        if (request.item && request.item !== item) continue;
        const snapshot = readings[item];
        const { state, path, owner } = snapshot.status;
        let action = row.found ? plannedAction(state, request.action) : 'skip';
        let reason = state;
        const rule =
          item === 'mcp' && action !== 'skip' && action !== 'remove'
            ? permissionTarget(row.cli, deps)
            : null;
        if (rule) {
          try {
            const before = fingerprint(rule.path);
            rules.set(row.cli, { path: rule.path, before });
            if (before || rule.createIfAbsent)
              plan.permissions.push({
                cli: row.cli,
                path: rule.path,
                backupPath: before ? rule.backupPath : undefined,
              });
          } catch (error) {
            warn('Cannot read agent permissions', { path: rule.path, error: String(error) });
            action = 'skip';
            reason = 'unreadable';
          }
        }
        plan.entries.push({
          cli: row.cli,
          item,
          action,
          path: reason === 'unreadable' && rule ? rule.path : path,
          owner,
          backupPath: action !== 'skip' ? snapshot.backupPath : undefined,
          reason: action === 'skip' ? reason : undefined,
        });
      }
    }
    if (reviews.size >= 64) {
      const oldest = reviews.keys().next();
      if (!oldest.done) reviews.delete(oldest.value);
    }
    reviews.set(plan.id, { plan, request, targets, rules });
    return plan;
  }

  function apply(id: unknown): SetupResult[] {
    const review = typeof id === 'string' ? reviews.get(id) : undefined;
    if (!review) throw new RpcFault('invalid', 'Setup review expired');
    if (review.result) return review.result;
    const installed = readRecord();
    const results: SetupResult[] = [];
    for (const [cli, readings] of review.targets) {
      const entries = review.plan.entries.filter(
        (entry) => entry.cli === cli && entry.action !== 'skip',
      );
      if (!entries.length) continue;
      const notes: string[] = [];
      let file = '';
      try {
        for (const entry of review.plan.entries) {
          if (entry.cli !== cli) continue;
          file = entry.path;
          readings[entry.item].verify?.();
        }
        const rule = review.rules.get(cli);
        if (rule) {
          file = rule.path;
          assertFingerprint(file, rule.before);
        }
        if (entries.some((entry) => entry.item === 'mcp')) {
          file = readings.mcp.status.path;
          const live = mcp.status(null).clis.find((row) => row.cli === cli);
          const state = live && (live.user.outdated ? 'outdated' : mcpState[live.user.state]);
          if (!live?.found || state !== readings.mcp.status.state) {
            throw Object.assign(new Error('The MCP entry changed since review'), {
              code: 'ECHANGED',
            });
          }
        }
        for (const entry of entries) {
          file = entry.path;
          const remove = entry.action === 'remove';
          const key = itemKey(cli, entry.item, file);
          if (entry.item === 'mcp') {
            readings.mcp.verify?.();
            const result = mcp.act(
              {
                scope: 'user',
                cli,
                action: remove
                  ? 'uninstall'
                  : review.request.action === 'replace'
                    ? 'replace'
                    : 'install',
              },
              readings.mcp.verify,
            );
            if (!result.ok)
              throw Object.assign(new Error(result.errorCode), { code: result.errorCode });
            if (result.permissionErrorCode) notes.push(result.permissionErrorCode);
          } else {
            notes.push(...(readings[entry.item].write?.(remove, installed.get(key)) ?? []));
          }
          if (remove) installed.delete(key);
          else if (!installed.has(key)) {
            installed.set(key, {
              fileCreated: readings[entry.item].before === null,
              hookContainerCreated: readings[entry.item].hookContainerCreated,
            });
          }
          mkdirSync(deps.userDataDir, { recursive: true });
          atomicWriteFileSync(recordFile, JSON.stringify([...installed]));
        }
        results.push({ cli, ok: true, notes });
      } catch (error) {
        results.push({ cli, ok: false, code: setupError(error), path: file, notes });
      }
    }
    review.result = results;
    return results;
  }

  function refresh() {
    for (const row of mcp.status(null).clis) {
      const { hook } = snapshots(row);
      if (hook.status.state !== 'outdated') continue;
      if (row.cli === 'codex' && hook.commandChanges) continue;
      try {
        hook.write?.(false);
      } catch (error) {
        warn('Cannot refresh agent setup item', {
          path: hook.status.path,
          error: String(error),
        });
      }
    }
    const { attention } = status(null);
    if (attention.length) warn('Agent setup needs attention', { items: attention });
  }
  return { status, plan, apply, refresh };
}
