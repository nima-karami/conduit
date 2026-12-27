import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteFileSync } from '@conduit/workspace/atomic-write';
import {
  coercePolicyLayer,
  DEFAULT_TOOL_POLICY,
  isCloudTool,
  isRecord,
  type PolicyLayer,
  TOOL_NAMES,
  TOOL_SPECS,
} from '@conduit/workspace/conduit-mcp/tool-policy';
import { readBlob, readFileState } from '@conduit/workspace/config';
import {
  REMOTE_SETTINGS_KEYS,
  type RemoteSettings,
} from '@conduit/workspace/contracts/machine-config';
import {
  SERVER_SETTINGS_KEYS,
  type ServerSettings,
} from '@conduit/workspace/contracts/server-protocol';
import {
  judgePersistedVersion,
  SERVER_FILE_VERSION,
} from '@conduit/workspace/contracts/session-identity';
import { printableName } from '@conduit/workspace/network/addresses';
import { type AppSettings, coerceSettings, restoreSettings } from '@conduit/workspace/settings';

// v0.82.2 serialized a complete policy for the tools it knew, before signed-in Cloud tools.
const RELEASED_POLICY_TOOLS = TOOL_NAMES.filter((tool) => !isCloudTool(tool));

const FILE = 'server-settings.json';
const CORRUPT_FILE = 'server-settings.corrupt.json';

const isFile = (p: string): boolean => statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;

const serverPart = (all: AppSettings): ServerSettings =>
  Object.fromEntries(SERVER_SETTINGS_KEYS.map((k) => [k, all[k]])) as ServerSettings;
const pick = (raw: Record<string, unknown>): ServerSettings => serverPart(coerceSettings(raw));

/**
 * Retired server keys a stored file may still hold. They reach coerceSettings on read so it can
 * migrate them (autoResumeOnLimit → autoResume, spec 2026-11-13 §3 "Settings"). A settings patch
 * drops them; the default-agent migration keeps the original policy provenance.
 */
const LEGACY_READ_KEYS: readonly string[] = ['autoResumeOnLimit', 'mcpTools'];

const keysOf = (raw: unknown, keep: readonly string[]): Record<string, unknown> =>
  typeof raw === 'object' && raw !== null
    ? Object.fromEntries(Object.entries(raw).filter(([k]) => keep.includes(k)))
    : {};
const serverKeysOf = (raw: unknown): Record<string, unknown> => keysOf(raw, SERVER_SETTINGS_KEYS);

/** The sole writer of server-settings.json (D7); the app's settings.json is only ever read, once. */
export class ServerSettingsStore {
  private value: ServerSettings;
  readonly explicitGlobal: PolicyLayer | undefined;
  readonly resolvedGlobal: PolicyLayer | undefined;
  private readonly writable: boolean;
  private readonly remoteAvailable: boolean;
  private readonly file: string;

  constructor(
    userData: string,
    private readonly onError: (message: string, data?: Record<string, unknown>) => void,
    private readonly isKnownAgentId: (id: string) => boolean = () => false,
  ) {
    this.file = join(userData, FILE);
    let parsed: unknown;
    const sourceFile = readFileState(this.file);
    const blob = sourceFile.kind === 'text' ? sourceFile.text : undefined;
    try {
      parsed = blob === undefined ? undefined : JSON.parse(blob);
    } catch {
      parsed = undefined;
    }
    const appBlob = readBlob(join(userData, 'settings.json'));
    let appPayload: unknown;
    try {
      const app = appBlob ? JSON.parse(appBlob) : undefined;
      appPayload = app?.version === 1 ? app.settings : undefined;
    } catch {
      appPayload = undefined;
    }
    const envelope = isRecord(parsed) ? parsed : undefined;
    const judged = judgePersistedVersion(FILE, envelope?.version);
    const stored = envelope?.settings;
    const readable = judged === 'read' && isRecord(stored);
    const source = readable ? stored : appPayload;
    const raw =
      typeof source === 'object' && source !== null ? (source as Record<string, unknown>) : {};
    const globalLayer = coercePolicyLayer(raw.mcpToolPolicy);
    const rawGlobal = raw.mcpToolPolicy;
    const complete =
      isRecord(rawGlobal) && RELEASED_POLICY_TOOLS.every((tool) => Object.hasOwn(rawGlobal, tool));
    const releasedDefaults =
      complete &&
      Object.keys(rawGlobal).every((key) => TOOL_NAMES.some((tool) => tool === key)) &&
      TOOL_NAMES.every((tool) => {
        if (isCloudTool(tool) && !Object.hasOwn(rawGlobal, tool)) return true;
        const rule = rawGlobal[tool];
        const defaults = DEFAULT_TOOL_POLICY[tool];
        return (
          isRecord(rule) &&
          TOOL_SPECS[tool].fields.every((field) => rule[field] === defaults[field])
        );
      });
    const legacyTools = raw.mcpTools;
    const legacyBooleans =
      !isRecord(rawGlobal) &&
      isRecord(legacyTools) &&
      TOOL_NAMES.some((tool) => typeof Reflect.get(legacyTools, tool) === 'boolean');
    const effectiveGlobal = legacyBooleans ? coerceSettings(raw).mcpToolPolicy : globalLayer;
    this.resolvedGlobal = releasedDefaults
      ? {}
      : complete || legacyBooleans
        ? coercePolicyLayer(
            Object.fromEntries(
              TOOL_NAMES.map((tool) => [
                tool,
                Object.fromEntries(
                  TOOL_SPECS[tool].fields.flatMap((field) => {
                    const value = effectiveGlobal?.[tool]?.[field];
                    return value !== undefined && value !== DEFAULT_TOOL_POLICY[tool][field]
                      ? [[field, value]]
                      : [];
                  }),
                ),
              ]),
            ),
          )
        : undefined;
    this.explicitGlobal = complete && this.resolvedGlobal !== undefined ? undefined : globalLayer;
    this.remoteAvailable = readable || sourceFile.kind === 'absent';
    if (readable) {
      this.writable = true;
      const rawSettings = keysOf(stored, [...SERVER_SETTINGS_KEYS, ...LEGACY_READ_KEYS]);
      const needsDefaultAgent = !Object.hasOwn(rawSettings, 'defaultAgentId');
      if (needsDefaultAgent) rawSettings.defaultAgentId = restoreSettings(appBlob).defaultAgentId;
      this.value = pick(rawSettings);
      if (needsDefaultAgent) {
        this.writeDocument({
          ...envelope,
          settings: { ...stored, defaultAgentId: this.value.defaultAgentId },
        });
      }
      return;
    }
    if (sourceFile.kind === 'unreadable') {
      this.onError('server-settings.json is unreadable; not writing it', { code: sourceFile.code });
    }
    this.writable =
      sourceFile.kind === 'absent' ||
      (judged !== 'newer' && blob !== undefined && this.backUp(userData, blob));
    // Missing or corrupt: seeded from the app's file, which mirrors these keys (D7). A newer file
    // is unreadable for this run and is never replaced, so the seed only lives in memory.
    this.value = serverPart(restoreSettings(appBlob));
    this.write();
  }

  get(): ServerSettings {
    return this.value;
  }

  remoteView(): { rev: string; values: RemoteSettings } | { error: 'unavailable' } {
    if (!this.remoteAvailable) return { error: 'unavailable' };
    return this.remoteSnapshot(this.value);
  }

  setChecked(
    baseRev: string,
    patch: unknown,
  ):
    | { ok: true; rev: string }
    | { ok: false; error: 'stale' | 'unavailable' }
    | { ok: false; error: 'invalid_value'; key: string } {
    const current = this.remoteView();
    if ('error' in current) return { ok: false, error: current.error };
    if (baseRev !== current.rev) return { ok: false, error: 'stale' };
    if (!isRecord(patch)) return { ok: false, error: 'invalid_value', key: '' };
    const prototype = Object.getPrototypeOf(patch);
    if (prototype !== Object.prototype && prototype !== null) {
      return { ok: false, error: 'invalid_value', key: '' };
    }
    const entries = Object.entries(patch);
    if (entries.length === 0) return { ok: true, rev: current.rev };

    const next = pick({ ...this.value, ...patch });
    for (const [key, value] of entries) {
      if (
        !Object.hasOwn(current.values, key) ||
        Reflect.get(next, key) !== value ||
        (key === 'networkSelfName' && !printableName(next.networkSelfName)) ||
        (key === 'defaultAgentId' &&
          next.defaultAgentId !== '' &&
          !this.isKnownAgentId(next.defaultAgentId))
      ) {
        return { ok: false, error: 'invalid_value', key };
      }
    }
    if (!this.write(next)) return { ok: false, error: 'unavailable' };
    this.value = next;
    return { ok: true, rev: this.remoteSnapshot(next).rev };
  }

  private remoteSnapshot(settings: ServerSettings): { rev: string; values: RemoteSettings } {
    const values = Object.fromEntries(
      REMOTE_SETTINGS_KEYS.map((key) => [key, settings[key]]),
    ) as RemoteSettings;
    const rev = createHash('sha256').update(JSON.stringify(values)).digest('hex');
    return { rev, values };
  }

  /** Only server keys, coerced; returns whether anything changed. */
  patch(patch: unknown): boolean {
    const next = pick({ ...this.value, ...serverKeysOf(patch) });
    if (JSON.stringify(next) === JSON.stringify(this.value)) return false;
    this.value = next;
    this.write();
    return true;
  }

  /** A corrupt file is kept for the person to recover from; one that can't be is never replaced. */
  private backUp(userData: string, blob: string): boolean {
    const backup = join(userData, CORRUPT_FILE);
    // The first corruption is the one worth recovering from; a later one never replaces it.
    if (isFile(backup)) {
      this.onError('server-settings.json is corrupt; an earlier backup is kept; re-seeded');
      return true;
    }
    try {
      atomicWriteFileSync(backup, blob);
      this.onError('server-settings.json is corrupt; backed up and re-seeded');
      return true;
    } catch (e) {
      this.onError('server-settings.json is corrupt and its backup failed; not writing it', {
        error: e,
      });
      return false;
    }
  }

  private write(settings = this.value): boolean {
    return this.writeDocument({ version: SERVER_FILE_VERSION[FILE], settings });
  }

  private writeDocument(document: object): boolean {
    if (!this.writable) return false;
    try {
      atomicWriteFileSync(this.file, JSON.stringify(document));
      return true;
    } catch (e) {
      this.onError('server-settings.json write failed', { error: e });
      return false;
    }
  }
}
