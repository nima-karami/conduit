import type { ActivityPage, ActivityQuery } from '../conduit-mcp/activity-query';
import type { Assignment, AssignmentPoint, ProfileId } from '../conduit-mcp/policy-types';
import type { SetupPlan, SetupRequest, SetupResult, SetupStatus } from '../conduit-mcp/setup-types';
import type { LauncherDTO } from '../launchers';
import type { ServerSettings } from './server-protocol';

export const REMOTE_SETTINGS_KEYS = [
  'conduitMcp',
  'autoResume',
  'autoRelaunchStale',
  'restoreSessions',
  'scrollbackPersistence',
  'trackCwd',
  'networkSelfName',
  'defaultAgentId',
] as const satisfies readonly (keyof ServerSettings)[];

export type RemoteSettings = Pick<ServerSettings, (typeof REMOTE_SETTINGS_KEYS)[number]>;
export type ConfigFile = 'agents' | 'limits';
export const CONFIG_FILE_MAX_BYTES = 256 * 1024;
export type Consequence = 'agents_lose_access' | 'native_launch';

export const CONFIG_AREAS = [
  'settings',
  'agents',
  'limits',
  'launchers',
  'setup',
  'sessionRules',
] as const;
export type ConfigArea = (typeof CONFIG_AREAS)[number];
export type ConfigOp =
  | { op: 'settings.get' }
  | {
      op: 'settings.set';
      baseRev: string;
      patch: Partial<RemoteSettings>;
      confirmed: Consequence[];
    }
  | { op: 'file.get'; file: ConfigFile }
  | { op: 'file.set'; file: ConfigFile; baseRev: string; text: string }
  | { op: 'launchers.get' }
  | { op: 'launchers.rescan' }
  | { op: 'launchers.remove'; id: string }
  | { op: 'launchers.add'; commandLine: string; label: string | null }
  | { op: 'setup.get' }
  | { op: 'setup.plan'; request: SetupRequest }
  | { op: 'setup.apply'; planId: string }
  | { op: 'sessionRules.get' }
  | {
      op: 'sessionRules.set';
      baseRev: string;
      sessionId: string;
      assignment: Assignment | null;
      confirmed: Consequence[];
    }
  | { op: 'activity.get'; query: ActivityQuery };

export type ConfigResult =
  | { op: 'settings'; rev: string; values: RemoteSettings }
  | { op: 'file'; file: ConfigFile; rev: string; text: string }
  | {
      op: 'launchers';
      rev: string;
      launchers: LauncherDTO[];
      agents: { id: string; label: string }[];
    }
  | { op: 'setup'; rev: string; status: SetupStatus }
  | { op: 'setupPlan'; plan: SetupPlan }
  | { op: 'setupApplied'; results: SetupResult[] }
  | {
      op: 'sessionRules';
      rev: string;
      rows: {
        sessionId: string;
        assignment: Assignment | null;
        inheritedPoint: AssignmentPoint;
        inheritedProfileId: ProfileId;
      }[];
      spaces: { projectId: string; name: string }[];
      controllers: { machineId: string; name: string }[];
    }
  | { op: 'activity'; page: ActivityPage };

export const CONFIG_ERRORS = [
  'stale',
  'invalid_value',
  'needs_confirmation',
  'unavailable',
  'too_large',
  'not_found',
  'refused',
] as const;
export type ConfigError = (typeof CONFIG_ERRORS)[number];
export type ConfigReply =
  | { ok: true; result: ConfigResult }
  | {
      ok: false;
      error: ConfigError | 'peer_unreachable' | 'peer_incompatible' | 'peer_revoked' | 'no_answer';
      message: string;
      key?: string;
      consequences?: Consequence[];
      current?: ConfigResult;
    };
