import { createHash, randomUUID } from 'node:crypto';
import type { ActivityPage, ActivityQuery } from '@conduit/workspace/conduit-mcp/activity-query';
import type {
  Assignment,
  LocalPolicyReviewResult,
  PolicyEditError,
  PolicyEditResult,
} from '@conduit/workspace/conduit-mcp/policy-types';
import type {
  ProjectSetupPlan,
  ProjectSetupRequest,
  ProjectSetupResult,
  ProjectSetupStatus,
  SetupPlan,
  SetupRequest,
  SetupResult,
  SetupStatus,
} from '@conduit/workspace/conduit-mcp/setup-types';
import {
  type ConfigArea,
  type ConfigError,
  type ConfigFile,
  type ConfigOp,
  type ConfigReply,
  type ConfigResult,
  type Consequence,
  REMOTE_SETTINGS_KEYS,
  type RemoteSettings,
} from '@conduit/workspace/contracts/machine-config';
import type { LauncherDTO } from '@conduit/workspace/launchers';
import type { PolicyPort } from '../../conduit-mcp/permissions/policy-port';
import type { PolicyService } from '../../conduit-mcp/permissions/policy-service';
import type { ConfigFiles } from '../../domain/config-files';
import type { ServerSettingsStore } from '../../domain/server-settings';
import type { AuditEvent } from '../../network/audit-log';

type SessionRules = Extract<ConfigResult, { op: 'sessionRules' }>;
type ConfigRevs = Partial<Record<ConfigArea, string>>;
type ServedReply =
  | { ok: true; result: ConfigResult }
  | (Omit<Extract<ConfigReply, { ok: false }>, 'error'> & { error: ConfigError });

export interface LaunchersPort {
  list(): { launchers: LauncherDTO[]; agents: { id: string; label: string }[] };
  rescan(): void;
  removeCustom(id: unknown): boolean;
  addCustom(
    commandLine: unknown,
    label: unknown,
  ): { ok: true; id: string } | { ok: false; error: string };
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

type PreparedProject = Pick<ProjectSetupPlan, 'file'> & {
  apply(): ProjectSetupResult | 'stale';
};
export interface ConfigDeps {
  // The old links share this service but have no signed-in device.
  projectSetup?: {
    homes(): string[];
    status(home: string): ProjectSetupStatus['clis'];
    prepare(request: ProjectSetupRequest): PreparedProject | null;
    now(): number;
  };
  settings: Pick<ServerSettingsStore, 'remoteView' | 'setChecked'>;
  files: ConfigFiles;
  reloadAgents(): void;
  launchers: Pick<LaunchersPort, 'list' | 'addCustom'>;
  setup: SetupPort;
  rules: SessionRulesPort;
  policy: PolicyPort;
  activity(query: ActivityQuery): ActivityPage;
  audit(event: AuditEvent): void;
  log(area: ConfigArea): void;
  setTimer(callback: () => void, delayMs: number): () => void;
}

const FILE_NAMES: Record<ConfigFile, string> = {
  agents: 'agents.json',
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
function unconfirmed(
  losesAccess: boolean,
  startsNative: boolean,
  confirmed: readonly Consequence[],
): Consequence[] {
  const consequences: Consequence[] = [];
  if (losesAccess) consequences.push('agents_lose_access');
  if (startsNative) consequences.push('native_launch');
  return consequences.filter((item) => !confirmed.includes(item));
}

const NOT_SAVED = 'Some rules are not saved yet.';
const NOT_READABLE = 'The rules on this machine can’t be read.';
const ok = (result: ConfigResult): ServedReply => ({ ok: true, result });
const configFailure = (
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

/** `id` is null for this computer itself. */
interface ConfigCaller {
  id: string | null;
  name?: string;
}

/** This machine's settings. Who may ask is decided before: see config-part.ts. */
export function createConfigService(d: ConfigDeps) {
  const listeners = new Set<(revs: ConfigRevs) => void>();
  const dirty = new Set<ConfigArea>();
  const projectPlans = new Map<
    string,
    { owner: string | null; expires: number; homesRev: string; prepared: PreparedProject }
  >();
  const planOwners = new Map<string, string | null>();

  const settings = (): ServedReply => {
    const view = d.settings.remoteView();
    if ('error' in view) return configFailure(view.error);
    const values = Object.fromEntries(
      REMOTE_SETTINGS_KEYS.map((key) => [key, view.values[key]]),
    ) as RemoteSettings;
    return ok({ op: 'settings', rev: view.rev, values });
  };
  const readFile = (file: ConfigFile): ServedReply => {
    const result = d.files.read(file);
    return result.ok
      ? ok({ op: 'file', file, rev: result.rev, text: result.text })
      : configFailure(result.error);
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
    return view ? ok(view) : configFailure('unavailable');
  };
  const policy = (): Extract<ConfigResult, { op: 'policy' }> => {
    const { rev, policy: view } = d.policy.view();
    return {
      op: 'policy',
      rev,
      policy: {
        ...view,
        batchEdits: true,
        // These two say which file failed and why, and the notice of the old rules is this machine's own.
        saveError: view.saveError && (view.readOnly ? NOT_READABLE : NOT_SAVED),
        backupWarning: view.backupWarning && NOT_SAVED,
        migration: null,
      },
    };
  };

  function read(area: ConfigArea): ServedReply {
    switch (area) {
      case 'settings':
        return settings();
      case 'agents':
        return readFile(area);
      case 'launchers':
        return launchers();
      case 'setup':
        return setup();
      case 'sessionRules':
        return rules();
      case 'policy':
        return ok(policy());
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
    if (listeners.size === 0) return;
    const revs: ConfigRevs = {};
    for (const area of areas) {
      try {
        const current = read(area);
        if (current.ok && 'rev' in current.result) revs[area] = current.result.rev;
      } catch {
        d.log(area);
      }
    }
    if (Object.keys(revs).length === 0) return;
    for (const listener of [...listeners]) listener(revs);
  }

  function run(by: ConfigCaller, op: ConfigOp): ServedReply {
    const saved = (area: ConfigArea, target: string): void => {
      const { id: peer, name } = by;
      if (peer !== null)
        d.audit({ kind: 'config.set', peer, ...(name ? { peerName: name } : {}), target });
      changed(area);
    };

    const policyAfter = (before: string, result: PolicyEditResult): ServedReply => {
      // A restriction holds even when its file cannot be written; `saveError` in the answer says so.
      if (!result.ok && !result.applied) return configFailure(policyError(result.error));
      const now = policy();
      if (now.rev !== before) saved('policy', 'policy');
      return ok(now);
    };

    switch (op.op) {
      case 'settings.get':
        return settings();
      case 'settings.set': {
        const current = settings();
        if (!current.ok || current.result.op !== 'settings') return current;
        if (op.baseRev !== current.result.rev)
          return configFailure('stale', { current: current.result });
        const values = current.result.values;
        if (
          values.conduitMcp &&
          op.patch.conduitMcp === false &&
          !op.confirmed.includes('agents_lose_access')
        ) {
          return configFailure('needs_confirmation', { consequences: ['agents_lose_access'] });
        }
        const result = d.settings.setChecked(op.baseRev, op.patch);
        if (!result.ok)
          return configFailure(result.error, 'key' in result ? { key: result.key } : undefined);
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
          return configFailure(result.error, {
            ...(current?.ok ? { current: current.result } : {}),
            ...('message' in result ? { message: result.message } : {}),
          });
        }
        if (result.rev !== op.baseRev) {
          saved(op.file, FILE_NAMES[op.file]);
          d.reloadAgents();
        }
        return readFile(op.file);
      }
      case 'launchers.get':
        return launchers();
      case 'launchers.add': {
        const result = d.launchers.addCustom(op.commandLine, op.label);
        if (!result.ok) return configFailure('invalid_value', { message: result.error });
        saved('launchers', 'launchers');
        return launchers();
      }
      case 'projectSetup.get':
      case 'projectSetup.plan':
      case 'projectSetup.apply': {
        const port = d.projectSetup;
        if (!port) return configFailure('refused');
        const homes = new Set(port.homes());
        if (op.op === 'projectSetup.get') {
          const projects = [...homes].map((path) => ({ path, clis: port.status(path) }));
          return ok({ op: 'projectSetup', projects, rev: revision(projects) });
        }
        if (op.op === 'projectSetup.plan') {
          const { request } = op;
          if (!homes.has(request.path)) return configFailure('not_found');
          const prepared = port.prepare(request);
          if (!prepared) return configFailure('stale');
          const oldest = projectPlans.keys().next().value;
          if (projectPlans.size >= 128 && oldest !== undefined) projectPlans.delete(oldest);
          const id = randomUUID();
          projectPlans.set(id, {
            owner: by.id,
            expires: port.now() + 10 * 60_000,
            homesRev: revision([...homes].sort()),
            prepared,
          });
          const { file } = prepared;
          return ok({ op: 'projectSetupPlan', plan: { id, request, file } });
        }
        const plan = projectPlans.get(op.planId);
        if (!plan || plan.owner !== by.id) return configFailure('not_found');
        projectPlans.delete(op.planId);
        if (port.now() >= plan.expires || plan.homesRev !== revision([...homes].sort()))
          return configFailure('stale');
        const result = plan.prepared.apply();
        if (result === 'stale') return configFailure('stale');
        if (result.ok) saved('setup', 'setup');
        return ok({ op: 'projectSetupApplied', result });
      }
      case 'setup.get':
        return setup();
      case 'setup.plan': {
        const plan = d.setup.plan(op.request);
        const oldestPlan = planOwners.keys().next().value;
        if (planOwners.size >= 128 && oldestPlan !== undefined) planOwners.delete(oldestPlan);
        planOwners.set(plan.id, by.id);
        return ok({ op: 'setupPlan', plan });
      }
      case 'setup.apply': {
        if (planOwners.get(op.planId) !== by.id) return configFailure('not_found');
        planOwners.delete(op.planId);
        const results = d.setup.apply(op.planId);
        if (results.length !== 0) saved('setup', 'setup');
        return ok({ op: 'setupApplied', results });
      }
      case 'sessionRules.get':
        return rules();
      case 'sessionRules.set': {
        const current = d.rules.view();
        if (!current) return configFailure('unavailable');
        if (current.rev !== op.baseRev) return configFailure('stale', { current });
        if (!current.rows.some(({ sessionId }) => sessionId === op.sessionId))
          return configFailure('not_found');
        const review = d.rules.review(op.sessionId, op.assignment, op.baseRev);
        if (!review.ok) return configFailure(policyError(review.error));
        const point = { kind: 'session' as const, sessionId: op.sessionId };
        const effect = d.policy.review({ kind: 'assignment', point, assignment: op.assignment });
        if (!effect.ok) return configFailure(policyError(effect.error));
        const open = unconfirmed(
          effect.losesAccess,
          review.requiresNativeReview && review.activatesNative !== false,
          op.confirmed,
        );
        if (open.length !== 0) return configFailure('needs_confirmation', { consequences: open });
        const result = d.rules.saveAssignment(
          point,
          op.assignment,
          op.baseRev,
          review.requiresNativeReview ? review.digest : undefined,
        );
        if (!result.ok) return configFailure(policyError(result.error));
        saved('sessionRules', 'sessionRules');
        return rules();
      }
      case 'policy.get':
        return ok(policy());
      case 'policy.set': {
        const current = policy();
        if (op.baseRev !== current.rev) return configFailure('stale', { current });
        const review = d.policy.review(op.edit);
        if (!review.ok) return configFailure(policyError(review.error));
        const open = unconfirmed(
          review.losesAccess,
          review.nativeReview !== undefined,
          op.confirmed,
        );
        if (open.length !== 0) return configFailure('needs_confirmation', { consequences: open });
        return policyAfter(current.rev, d.policy.save(op.edit, review.nativeReview));
      }
      case 'policy.batch.review': {
        const review = d.policy.reviewBatch(op.edits);
        if (!review.ok) return configFailure(policyError(review.error));
        const { ok: _, ...details } = review;
        return ok({ op: 'policyBatchReview', requestId: op.requestId, ...details });
      }
      case 'policy.batch.save': {
        const before = policy();
        const result = d.policy.saveBatch(op.edits, op.editToken, op.digest, op.confirmed);
        if (!result.ok) {
          const error = policyError(result.error);
          if (error === 'stale') return configFailure(error, { current: before });
          return configFailure(
            error,
            result.consequences ? { consequences: result.consequences } : undefined,
          );
        }
        const after = policy();
        if (before.policy.editToken !== after.policy.editToken) {
          saved('policy', 'policy');
          changed('sessionRules');
        }
        return ok(after);
      }
      case 'policy.retry': {
        const current = policy();
        if (op.baseRev !== current.rev) return configFailure('stale', { current });
        return policyAfter(current.rev, d.policy.retry());
      }
      case 'grant.revoke': {
        const result = d.policy.revoke(op.id);
        if (!result.ok && !result.applied) return configFailure(policyError(result.error));
        saved('policy', 'policy');
        return ok(policy());
      }
      case 'activity.get':
        return ok({
          op: 'activity',
          page: d.activity({ ...op.query, limit: Math.min(op.query.limit ?? 100, 100) }),
        });
    }
  }

  return {
    run(by: ConfigCaller, op: ConfigOp): ServedReply {
      try {
        return run(by, op);
      } catch {
        return configFailure('unavailable');
      }
    },
    onChanged(listener: (revs: ConfigRevs) => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    changed,
    stop() {
      cancelFlush?.();
      cancelFlush = null;
      dirty.clear();
      planOwners.clear();
      projectPlans.clear();
      listeners.clear();
    },
  };
}
