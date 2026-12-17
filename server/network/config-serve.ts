import { createHash } from 'node:crypto';
import type { ActivityPage, ActivityQuery } from '../../src/conduit-mcp/activity-query';
import type { PolicyService } from '../../src/conduit-mcp/policy-service';
import type {
  Assignment,
  LocalPolicyReviewResult,
  PolicyEditError,
} from '../../src/conduit-mcp/policy-types';
import type {
  SetupPlan,
  SetupRequest,
  SetupResult,
  SetupStatus,
} from '../../src/conduit-mcp/setup-types';
import type { LinkFrame } from '../../src/contracts/link-protocol';
import {
  type ConfigArea,
  type ConfigError,
  type ConfigFile,
  type ConfigOp,
  type ConfigReply,
  type ConfigResult,
  REMOTE_SETTINGS_KEYS,
  type RemoteSettings,
} from '../../src/contracts/machine-config';
import type { LauncherDTO } from '../../src/launchers';
import type { LinkChannel } from '../../src/network/link-channel';
import type { ConfigFiles } from '../domain/config-files';
import type { ServerSettingsStore } from '../domain/server-settings';
import type { AuditEvent } from './audit-log';

type ConfigRequest = Extract<LinkFrame, { t: 'config.req' }>;
type ConfigResponse = Extract<LinkFrame, { t: 'config.res' | 'config.changed' }>;
type SessionRules = Extract<ConfigResult, { op: 'sessionRules' }>;
type ServedReply =
  | { ok: true; result: ConfigResult }
  | (Omit<Extract<ConfigReply, { ok: false }>, 'error'> & { error: ConfigError });

export interface LaunchersPort {
  list(): { launchers: LauncherDTO[]; agents: { id: string; label: string }[] };
  rescan(): void;
  addCustom(
    commandLine: unknown,
    label: unknown,
  ): { ok: true; id: string } | { ok: false; error: string };
  removeCustom(id: unknown): boolean;
}

export interface SetupPort {
  status(projectPath: null): SetupStatus;
  plan(request: SetupRequest): SetupPlan;
  apply(id: string): SetupResult[];
}

export interface SessionRulesPort {
  view(): SessionRules | null;
  review(
    sessionId: string,
    assignment: Assignment | null,
    rev: string,
  ): LocalPolicyReviewResult & { activatesNative?: boolean };
  saveAssignment: PolicyService['saveAssignment'];
}

export interface ConfigServeDeps {
  controller(machineId: string): { name: string } | null;
  /** Live owner links with the configuration minor on their accepted channel. */
  controllers(): string[];
  settings: Pick<ServerSettingsStore, 'remoteView' | 'setChecked'>;
  files: ConfigFiles;
  reloadAgents(): void;
  launchers: LaunchersPort;
  setup: SetupPort;
  rules: SessionRulesPort;
  activity(query: ActivityQuery): ActivityPage;
  send(machineId: string, frame: ConfigResponse): void;
  audit(event: AuditEvent): void;
  log(area: ConfigArea): void;
  setTimer(callback: () => void, delayMs: number): () => void;
}

const FILE_NAMES: Record<ConfigFile, string> = {
  agents: 'agents.json',
  limits: 'limit-rules.json',
};
const MESSAGES: Record<ConfigError, string> = {
  stale: 'Configuration changed on this machine.',
  invalid_value: 'This machine refused an invalid value.',
  needs_confirmation: 'Confirm this change before saving.',
  unavailable: 'Configuration is unavailable on this machine.',
  too_large: 'Configuration is too large to send.',
  not_found: 'The requested item was not found on this machine.',
  refused: 'This link is not authorized to manage configuration.',
};
const ok = (result: ConfigResult): ServedReply => ({ ok: true, result });
const failure = (
  error: ConfigError,
  extra?: Pick<Extract<ConfigReply, { ok: false }>, 'key' | 'consequences' | 'current'> & {
    message?: string;
  },
): ServedReply => ({ ok: false, error, message: MESSAGES[error], ...extra });
const revision = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

function policyError(error: PolicyEditError): ConfigError {
  switch (error) {
    case 'conflict':
      return 'stale';
    case 'invalid-value':
    case 'unknown-profile':
      return 'invalid_value';
    case 'not-found':
    case 'no-copy':
      return 'not_found';
    case 'too-large':
      return 'too_large';
    case 'native-review-required':
      return 'needs_confirmation';
    default:
      return 'unavailable';
  }
}

export function createConfigServe(d: ConfigServeDeps) {
  const dirty = new Set<ConfigArea>();
  const refusedUntil = new Map<string, number>();
  const planOwners = new Map<string, string>();

  const settings = (): ServedReply => {
    const view = d.settings.remoteView();
    if ('error' in view) return failure(view.error);
    const values = Object.fromEntries(
      REMOTE_SETTINGS_KEYS.map((key) => [key, view.values[key]]),
    ) as RemoteSettings;
    return ok({ op: 'settings', rev: view.rev, values });
  };
  const readFile = (file: ConfigFile): ServedReply => {
    const result = d.files.read(file);
    return result.ok
      ? ok({ op: 'file', file, rev: result.rev, text: result.text })
      : failure(result.error);
  };
  const launchers = (): ServedReply => {
    const list = d.launchers.list();
    return ok({ op: 'launchers', rev: revision(list), ...list });
  };
  const setup = (): ServedReply => {
    const status = d.setup.status(null);
    return ok({ op: 'setup', rev: revision(status), status });
  };
  const rules = (): ServedReply => {
    const view = d.rules.view();
    return view ? ok(view) : failure('unavailable');
  };

  function read(area: ConfigArea): ServedReply {
    switch (area) {
      case 'settings':
        return settings();
      case 'agents':
      case 'limits':
        return readFile(area);
      case 'launchers':
        return launchers();
      case 'setup':
        return setup();
      case 'sessionRules':
        return rules();
    }
  }

  let cancelFlush: (() => void) | null = null;
  function changed(area: ConfigArea): void {
    dirty.add(area);
    cancelFlush ??= d.setTimer(flush, 250);
  }

  function flush(): void {
    const areas = [...dirty];
    dirty.clear();
    cancelFlush = null;
    const controllers = d.controllers();
    if (controllers.length === 0) return;
    const revs: Extract<LinkFrame, { t: 'config.changed' }>['revs'] = {};
    for (const area of areas) {
      try {
        const current = read(area);
        if (current.ok && 'rev' in current.result) revs[area] = current.result.rev;
      } catch {
        d.log(area);
      }
    }
    if (Object.keys(revs).length === 0) return;
    for (const machineId of controllers) d.send(machineId, { t: 'config.changed', revs });
  }

  function run(machineId: string, name: string, op: ConfigOp): ServedReply {
    const saved = (area: ConfigArea, target: string): void => {
      d.audit({ kind: 'config.set', peer: machineId, peerName: name, target });
      changed(area);
    };

    switch (op.op) {
      case 'settings.get':
        return settings();
      case 'settings.set': {
        const current = settings();
        if (!current.ok || current.result.op !== 'settings') return current;
        if (op.baseRev !== current.result.rev) return failure('stale', { current: current.result });
        const values = current.result.values;
        if (
          values.conduitMcp &&
          op.patch.conduitMcp === false &&
          !op.confirmed.includes('agents_lose_access')
        ) {
          return failure('needs_confirmation', { consequences: ['agents_lose_access'] });
        }
        const result = d.settings.setChecked(op.baseRev, op.patch);
        if (!result.ok)
          return failure(result.error, 'key' in result ? { key: result.key } : undefined);
        const keys = REMOTE_SETTINGS_KEYS.filter(
          (key) => Object.hasOwn(op.patch, key) && op.patch[key] !== values[key],
        );
        if (keys.length !== 0) saved('settings', keys.join(', '));
        return settings();
      }
      case 'file.get':
        return readFile(op.file);
      case 'file.set': {
        const result = d.files.write(op.file, op.baseRev, op.text);
        if (!result.ok) {
          const current = result.error === 'stale' ? readFile(op.file) : null;
          return failure(result.error, {
            ...(current?.ok ? { current: current.result } : {}),
            ...('message' in result ? { message: result.message } : {}),
          });
        }
        if (result.rev !== op.baseRev) {
          saved(op.file, FILE_NAMES[op.file]);
          if (op.file === 'agents') d.reloadAgents();
        }
        return readFile(op.file);
      }
      case 'launchers.get':
        return launchers();
      case 'launchers.rescan':
        d.launchers.rescan();
        saved('launchers', 'launchers');
        return launchers();
      case 'launchers.add': {
        const result = d.launchers.addCustom(op.commandLine, op.label);
        if (!result.ok) return failure('invalid_value', { message: result.error });
        saved('launchers', 'launchers');
        return launchers();
      }
      case 'launchers.remove':
        if (!d.launchers.removeCustom(op.id)) return failure('not_found');
        saved('launchers', 'launchers');
        return launchers();
      case 'setup.get':
        return setup();
      case 'setup.plan': {
        const plan = d.setup.plan(op.request);
        const oldestPlan = planOwners.keys().next().value;
        if (planOwners.size >= 128 && oldestPlan !== undefined) planOwners.delete(oldestPlan);
        planOwners.set(plan.id, machineId);
        return ok({ op: 'setupPlan', plan });
      }
      case 'setup.apply': {
        if (planOwners.get(op.planId) !== machineId) return failure('not_found');
        planOwners.delete(op.planId);
        const results = d.setup.apply(op.planId);
        if (results.length !== 0) saved('setup', 'setup');
        return ok({ op: 'setupApplied', results });
      }
      case 'sessionRules.get':
        return rules();
      case 'sessionRules.set': {
        const current = d.rules.view();
        if (!current) return failure('unavailable');
        if (current.rev !== op.baseRev) return failure('stale', { current });
        if (!current.rows.some(({ sessionId }) => sessionId === op.sessionId))
          return failure('not_found');
        const review = d.rules.review(op.sessionId, op.assignment, op.baseRev);
        if (!review.ok) return failure(policyError(review.error));
        if (
          review.requiresNativeReview &&
          review.activatesNative !== false &&
          !op.confirmed.includes('native_launch')
        ) {
          return failure('needs_confirmation', { consequences: ['native_launch'] });
        }
        const result = d.rules.saveAssignment(
          { kind: 'session', sessionId: op.sessionId },
          op.assignment,
          op.baseRev,
          review.requiresNativeReview ? review.digest : undefined,
        );
        if (!result.ok) return failure(policyError(result.error));
        saved('sessionRules', 'sessionRules');
        return rules();
      }
      case 'activity.get':
        return ok({
          op: 'activity',
          page: d.activity({ ...op.query, limit: Math.min(op.query.limit ?? 100, 100) }),
        });
    }
  }

  return {
    async request(
      machineId: string,
      frame: ConfigRequest,
      channel: LinkChannel | null,
    ): Promise<void> {
      const controller = channel === 'accepted' ? d.controller(machineId) : null;
      let response: ServedReply;
      if (!controller) {
        const now = Date.now();
        if ((refusedUntil.get(machineId) ?? 0) <= now) {
          for (const [id, until] of refusedUntil) if (until <= now) refusedUntil.delete(id);
          refusedUntil.set(machineId, now + 60_000);
          d.audit({ kind: 'config.refused', peer: machineId });
        }
        response = failure('refused');
      } else {
        try {
          response = run(machineId, controller.name, frame.op);
        } catch {
          response = failure('unavailable');
        }
      }
      d.send(machineId, { t: 'config.res', id: frame.id, ...response });
    },
    changed,
    stop() {
      cancelFlush?.();
      cancelFlush = null;
      dirty.clear();
      planOwners.clear();
      refusedUntil.clear();
    },
  };
}
