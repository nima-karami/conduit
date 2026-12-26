import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parsePolicyFile } from '../../../packages/workspace/conduit-mcp/policy-file';
import { BUILT_IN_PROFILES } from '../../../packages/workspace/conduit-mcp/policy-profiles';
import {
  DEFAULT_TOOL_POLICY,
  isCloudTool,
  TOOL_NAMES,
} from '../../../packages/workspace/conduit-mcp/tool-policy';
import { tempRoots } from '../../../test/helpers/temp-roots';
import { migrateLegacyPolicy } from '../conduit-mcp/permissions/policy-migration';
import { ServerSettingsStore } from './server-settings';

const roots = tempRoots('server-settings-migration-');
afterEach(roots.cleanup);

function store(raw: unknown, name = 'server-settings.json') {
  const dir = roots.root();
  writeFileSync(join(dir, name), JSON.stringify({ version: 1, settings: { mcpToolPolicy: raw } }));
  return new ServerSettingsStore(dir, () => {});
}

describe('legacy global migration provenance', () => {
  it('records boolean conversion when the global policy is null', () => {
    const dir = roots.root();
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({
        version: 1,
        settings: { mcpToolPolicy: null, mcpTools: { list_sessions: false } },
      }),
    );
    const settings = new ServerSettingsStore(dir, () => {});
    expect(settings.get().mcpToolPolicy.list_sessions.access).toBe('off');
    expect(settings.explicitGlobal).toBeUndefined();
    expect(settings.resolvedGlobal).toEqual({ list_sessions: { access: 'off' } });
  });

  it.each(['server-settings.json', 'settings.json'])(
    'records effective legacy boolean differences in %s without inventing choices',
    (file) => {
      const dir = roots.root();
      writeFileSync(
        join(dir, file),
        JSON.stringify({
          version: 1,
          settings: { mcpTools: { list_sessions: false, open_terminal: true, unknown: true } },
        }),
      );
      const settings = new ServerSettingsStore(dir, () => {});
      expect(settings.explicitGlobal).toBeUndefined();
      expect(settings.resolvedGlobal).toEqual({
        list_sessions: { access: 'off' },
        open_terminal: { access: 'on', when: 'always' },
      });
      expect(settings.get().mcpToolPolicy.list_sessions.access).toBe('off');
      expect(settings.get().mcpToolPolicy.open_terminal).toMatchObject({
        access: 'on',
        when: 'always',
      });
      const result = migrateLegacyPolicy({
        global: settings.get().mcpToolPolicy,
        resolvedGlobal: settings.resolvedGlobal,
        byCli: {},
        sessions: [],
      });
      expect(result.notes.migrationSummary?.[0]).toMatchObject({
        provenance: 'resolved-global',
        fields: [
          { tool: 'list_sessions', field: 'access', value: 'off' },
          { tool: 'open_terminal', field: 'access', value: 'on' },
          { tool: 'open_terminal', field: 'when', value: 'always' },
        ],
      });
    },
  );

  it('does not report legacy booleans whose effective values remain defaults', () => {
    const dir = roots.root();
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({ version: 1, settings: { mcpTools: { list_sessions: true, bogus: true } } }),
    );
    const settings = new ServerSettingsStore(dir, () => {});
    expect(settings.explicitGlobal).toBeUndefined();
    expect(settings.resolvedGlobal).toBeUndefined();
  });

  it.each(['server-settings.json', 'settings.json'])(
    'records only valid effective differences in a complete %s layer',
    (file) => {
      const input = structuredClone(DEFAULT_TOOL_POLICY);
      input.send_input.access = 'off';
      const raw = {
        ...input,
        open_file: { ...input.open_file, access: 'invalid', reach: 'invalid' },
        unknown: { access: 'on' },
      };
      const settings = store(raw, file);
      expect(settings.explicitGlobal).toBeUndefined();
      expect(settings.resolvedGlobal).toEqual({ send_input: { access: 'off' } });
      const result = migrateLegacyPolicy({
        global: settings.get().mcpToolPolicy,
        resolvedGlobal: settings.resolvedGlobal,
        byCli: {},
        sessions: [],
      });
      expect(result.notes.migrationSummary).toEqual([
        expect.objectContaining({
          point: { kind: 'default' },
          provenance: 'resolved-global',
          fields: [{ tool: 'send_input', field: 'access', value: 'off' }],
        }),
      ]);
      expect(result.assignments.some(({ point }) => point.kind === 'default')).toBe(true);
      const persisted = parsePolicyFile(
        JSON.stringify({
          version: 3,
          profiles: BUILT_IN_PROFILES,
          overrides: [],
          sessionDenials: [],
          ...result,
        }),
      );
      expect(persisted.ok && persisted.file.notes.migrationSummary).toEqual(
        result.notes.migrationSummary,
      );
    },
  );

  it('acknowledges the v0.82.2 defaults without depicting a conversion', () => {
    const settings = store(
      Object.fromEntries(
        TOOL_NAMES.filter((tool) => !isCloudTool(tool)).map((tool) => [
          tool,
          DEFAULT_TOOL_POLICY[tool],
        ]),
      ),
    );
    expect(settings.explicitGlobal).toBeUndefined();
    expect(settings.resolvedGlobal).toEqual({});
    const result = migrateLegacyPolicy({
      global: settings.get().mcpToolPolicy,
      resolvedGlobal: settings.resolvedGlobal,
      byCli: {},
      sessions: [],
    });
    expect(result.notes.migrationSummary).toBeUndefined();
    expect(result.notes.migrationAcknowledged).toBe(true);
  });

  it('retains explicit sparse values even when equal to defaults', () => {
    const settings = store({ send_input: { access: 'ask' } });
    expect(settings.explicitGlobal).toEqual({ send_input: { access: 'ask' } });
    expect(settings.resolvedGlobal).toBeUndefined();
  });
});

function remoteSettings(settings: ServerSettingsStore) {
  const view = settings.remoteView();
  if ('error' in view) throw new Error(view.error);
  return view;
}

describe('machine settings', () => {
  it('migrates the app default agent only once', () => {
    const dir = roots.root();
    const app = join(dir, 'settings.json');
    const server = join(dir, 'server-settings.json');
    writeFileSync(app, JSON.stringify({ version: 1, settings: { defaultAgentId: 'claude' } }));
    writeFileSync(server, JSON.stringify({ version: 1, settings: { trackCwd: false } }));
    expect(new ServerSettingsStore(dir, () => {}).get()).toMatchObject({
      defaultAgentId: 'claude',
      trackCwd: false,
    });
    writeFileSync(app, JSON.stringify({ version: 1, settings: { defaultAgentId: 'codex' } }));
    expect(new ServerSettingsStore(dir, () => {}).get().defaultAgentId).toBe('claude');
    expect(new ServerSettingsStore(roots.root(), () => {}).get().defaultAgentId).toBe('');
  });

  it('refuses stale and invalid patches without changing settings', () => {
    const settings = new ServerSettingsStore(roots.root(), () => {});
    const { rev, values } = remoteSettings(settings);
    expect(settings.setChecked(rev, { trackCwd: !values.trackCwd })).toEqual({
      ok: true,
      rev: remoteSettings(settings).rev,
    });
    const current = remoteSettings(settings);
    expect(settings.setChecked(rev, { trackCwd: values.trackCwd })).toEqual({
      ok: false,
      error: 'stale',
    });
    for (const [key, value] of [
      ['autoResume', 'unknown'],
      ['networkSelfName', 'invalid\nname'],
      ['trackCwd', 1],
      ['autoResumeMessage', 'hidden'],
    ]) {
      expect(settings.setChecked(current.rev, { [key]: value })).toEqual({
        ok: false,
        error: 'invalid_value',
        key,
      });
    }
    expect(settings.remoteView()).toEqual(current);
  });

  it('keeps memory unchanged when the settings file cannot be written', () => {
    const dir = roots.root();
    const file = join(dir, 'server-settings.json');
    const errors: string[] = [];
    const settings = new ServerSettingsStore(dir, (error) => errors.push(error));
    const before = remoteSettings(settings);
    unlinkSync(file);
    mkdirSync(file);
    expect(settings.setChecked(before.rev, { trackCwd: !before.values.trackCwd })).toEqual({
      ok: false,
      error: 'unavailable',
    });
    expect(settings.remoteView()).toEqual(before);
    expect(errors).toHaveLength(1);
  });

  it('recovers corrupt settings locally but refuses remote access until restart', () => {
    const dir = roots.root();
    const file = join(dir, 'server-settings.json');
    const corrupt = '{ corrupt';
    writeFileSync(file, corrupt);
    const settings = new ServerSettingsStore(dir, () => {});
    expect(settings.get().defaultAgentId).toBe('');
    expect(readFileSync(join(dir, 'server-settings.corrupt.json'), 'utf8')).toBe(corrupt);
    const recovered = readFileSync(file, 'utf8');
    expect(settings.remoteView()).toEqual({ error: 'unavailable' });
    expect(settings.setChecked('any', { defaultAgentId: 'claude' })).toEqual({
      ok: false,
      error: 'unavailable',
    });
    expect(readFileSync(file, 'utf8')).toBe(recovered);
    expect(remoteSettings(new ServerSettingsStore(dir, () => {})).values.defaultAgentId).toBe('');
  });

  it('refuses an unreadable file without replacing it', () => {
    const dir = roots.root();
    const file = join(dir, 'server-settings.json');
    mkdirSync(file);
    const errors: string[] = [];
    const settings = new ServerSettingsStore(dir, (error) => errors.push(error));
    expect(settings.remoteView()).toEqual({ error: 'unavailable' });
    expect(settings.setChecked('any', { defaultAgentId: 'claude' })).toEqual({
      ok: false,
      error: 'unavailable',
    });
    settings.patch({ defaultAgentId: 'claude' });
    expect(errors).toEqual([expect.stringContaining('is unreadable')]);
    expect(() => writeFileSync(join(file, 'still-a-directory'), '')).not.toThrow();
  });

  it('leaves settings from a newer server untouched', () => {
    const dir = roots.root();
    const file = join(dir, 'server-settings.json');
    const original = JSON.stringify({ version: 999, settings: {} });
    writeFileSync(file, original);
    const settings = new ServerSettingsStore(dir, () => {});
    expect(settings.setChecked('any', { defaultAgentId: 'claude' })).toEqual({
      ok: false,
      error: 'unavailable',
    });
    expect(readFileSync(file, 'utf8')).toBe(original);
  });
});

describe('reviewed machine settings', () => {
  it('checks the current registry for the default agent while leaving local patches permissive', () => {
    const known = new Set(['claude']);
    const settings = new ServerSettingsStore(
      roots.root(),
      () => {},
      (id) => known.has(id),
    );
    const { rev } = remoteSettings(settings);
    for (const id of ['unknown', 'x'.repeat(1_000_000)]) {
      expect(settings.setChecked(rev, { defaultAgentId: id })).toEqual({
        ok: false,
        error: 'invalid_value',
        key: 'defaultAgentId',
      });
    }
    expect(settings.setChecked(rev, { defaultAgentId: 'claude' }).ok).toBe(true);
    known.delete('claude');
    const current = remoteSettings(settings);
    expect(settings.setChecked(current.rev, { defaultAgentId: 'claude' }).ok).toBe(false);
    expect(settings.setChecked(current.rev, { defaultAgentId: '' }).ok).toBe(true);
    expect(settings.patch({ defaultAgentId: 'local-value' })).toBe(true);
  });

  it('rejects prototype keys and nested values', () => {
    const settings = new ServerSettingsStore(roots.root(), () => {});
    const before = remoteSettings(settings);
    for (const [key, value] of [
      ['__proto__', { trackCwd: false }],
      ['constructor', false],
      ['trackCwd', { value: false }],
      ['autoResume', ['always']],
    ]) {
      expect(settings.setChecked(before.rev, { [String(key)]: value })).toEqual({
        ok: false,
        error: 'invalid_value',
        key,
      });
    }
    expect(settings.remoteView()).toEqual(before);
  });

  it('makes an empty checked patch a no-op even if the file cannot be written', () => {
    const dir = roots.root();
    const file = join(dir, 'server-settings.json');
    const settings = new ServerSettingsStore(dir, () => {});
    const { rev } = remoteSettings(settings);
    unlinkSync(file);
    mkdirSync(file);
    expect(settings.setChecked(rev, {})).toEqual({ ok: true, rev });
  });

  it('includes local changes in the checked revision', () => {
    const settings = new ServerSettingsStore(roots.root(), () => {});
    const { rev, values } = remoteSettings(settings);
    settings.patch({ trackCwd: !values.trackCwd });
    const changed = remoteSettings(settings);
    expect(changed.rev).not.toBe(rev);
    expect(settings.setChecked(rev, { trackCwd: values.trackCwd })).toEqual({
      ok: false,
      error: 'stale',
    });
  });

  it('preserves sparse explicit policy and unknown keys when adding the default agent', () => {
    const dir = roots.root();
    const file = join(dir, 'server-settings.json');
    const mcpToolPolicy = { send_input: { access: 'ask' } };
    const original = {
      version: 1,
      extra: { opaque: [' keep spacing ', 0, false, null] },
      settings: {
        mcpToolPolicy,
        autoResumeOnLimit: false,
        trackCwd: 'wrong type',
        futureKey: { x: 1, opaque: [' keep nested spacing ', null] },
      },
    };
    writeFileSync(file, JSON.stringify(original));
    const first = new ServerSettingsStore(dir, () => {});
    expect(first.explicitGlobal).toEqual(mcpToolPolicy);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      ...original,
      settings: { ...original.settings, defaultAgentId: '' },
    });
    const restarted = new ServerSettingsStore(dir, () => {});
    expect(restarted.explicitGlobal).toEqual(mcpToolPolicy);
  });
});
