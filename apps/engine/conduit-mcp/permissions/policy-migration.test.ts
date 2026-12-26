import { describe, expect, it } from 'vitest';
import { decide } from '../../../../packages/workspace/conduit-mcp/policy-engine';
import {
  parsePolicyFile,
  serializePolicyFile,
} from '../../../../packages/workspace/conduit-mcp/policy-file';
import {
  DECISION_OF_ACCESS,
  effectiveRule,
  pointKey,
  profileById,
  WORKER_PROFILE,
} from '../../../../packages/workspace/conduit-mcp/policy-profiles';
import { propagateLegacyPatch } from '../../../../packages/workspace/conduit-mcp/policy-projection';
import type {
  Assignment,
  AssignmentPoint,
  PolicyState,
  ToolRule,
} from '../../../../packages/workspace/conduit-mcp/policy-types';
import {
  DEFAULT_TOOL_POLICY,
  type GlobalPolicy,
  isMachineTool,
  type PolicyLayer,
  type PolicyLayers,
  resolvePolicy,
  TOOL_GROUPS,
  TOOL_NAMES,
  type ToolName,
  type ToolPolicy,
} from '../../../../packages/workspace/conduit-mcp/tool-policy';
import { type LegacyPolicy, migrateLegacyPolicy } from './policy-migration';

const todayRule = (p: ToolPolicy): ToolRule => ({
  decision: DECISION_OF_ACCESS[p.access],
  when: p.when ?? null,
  reach: p.reach ?? null,
  move: p.move ?? null,
});

const sessionAndEditor = TOOL_GROUPS.filter(
  (g) => g.group === 'sessions' || g.group === 'editor',
).flatMap((g) => g.tools);

const allOnLayer = (): PolicyLayer => {
  const layer: PolicyLayer = {};
  for (const t of sessionAndEditor) layer[t] = { access: 'on' };
  return layer;
};

const stateOf = (entries: Array<[AssignmentPoint, Assignment]>): PolicyState => ({
  profiles: [],
  assignments: new Map(entries.map(([p, a]) => [pointKey(p), a])),
  grants: [],
  overrides: [],
  sessionDenials: [],
  failClosed: false,
});

const assignmentAt = (
  out: ReturnType<typeof migrateLegacyPolicy>,
  point: AssignmentPoint,
): Assignment => {
  const found = out.assignments.find((x) => pointKey(x.point) === pointKey(point));
  if (!found) throw new Error(`no assignment at ${pointKey(point)}`);
  return found.assignment;
};

const effectiveAt = (state: PolicyState, point: AssignmentPoint, tool: ToolName): ToolRule => {
  const a = state.assignments.get(pointKey(point));
  if (!a) throw new Error(`no assignment at ${pointKey(point)}`);
  return effectiveRule(profileById(state, a.profileId) ?? WORKER_PROFILE, a, tool, null);
};

describe('migrateLegacyPolicy', () => {
  it('all-on override becomes Lead with onScreenOnly and resolves identically for all 23 tools', () => {
    const layer = allOnLayer();
    const out = migrateLegacyPolicy({
      global: DEFAULT_TOOL_POLICY,
      byCli: {},
      sessions: [{ sessionId: 's1', layer, cli: null }],
    });
    const point: AssignmentPoint = { kind: 'session', sessionId: 's1' };
    expect(assignmentAt(out, point)).toEqual({
      profileId: 'lead',
      exceptions: [],
      onScreenOnly: true,
      pinned: sessionAndEditor.map((t) => `${t}.access`).sort(),
    });

    const state = stateOf([[point, assignmentAt(out, point)]]);
    for (const tool of TOOL_NAMES.filter((t) => !isMachineTool(t))) {
      const today = todayRule(
        resolvePolicy(tool, { session: layer, global: DEFAULT_TOOL_POLICY }).policy,
      );
      expect(effectiveAt(state, point, tool), tool).toEqual(today);
    }
  });

  it('recognizes a v0.64 all-on session even when a later Library policy differs', () => {
    const layer = allOnLayer();
    const out = migrateLegacyPolicy({
      global: { ...DEFAULT_TOOL_POLICY, browse_library: { access: 'off' } },
      byCli: {},
      sessions: [{ sessionId: 's1', layer, cli: null }],
    });
    expect(assignmentAt(out, { kind: 'session', sessionId: 's1' })).toEqual({
      profileId: 'lead',
      exceptions: [],
      onScreenOnly: true,
      pinned: sessionAndEditor.map((tool) => `${tool}.access`).sort(),
    });
  });

  it('partial override becomes Worker + one exception per changed field', () => {
    const out = migrateLegacyPolicy({
      global: DEFAULT_TOOL_POLICY,
      byCli: {},
      sessions: [
        {
          sessionId: 's1',
          layer: { open_file: { access: 'off' }, read_screen: { when: 'always' } },
          cli: null,
        },
      ],
    });
    expect(out.assignments).toEqual([
      {
        point: { kind: 'session', sessionId: 's1' },
        assignment: {
          profileId: 'worker',
          onScreenOnly: false,
          exceptions: [
            { tool: 'read_screen', scope: { kind: 'anywhere' }, rule: { when: 'always' } },
            { tool: 'open_file', scope: { kind: 'anywhere' }, rule: { decision: 'deny' } },
          ],
          pinned: ['open_file.access', 'read_screen.when'],
        },
      },
    ]);
  });

  it('a session layer resolves over its CLI layer and global, as today', () => {
    const cliLayer: PolicyLayer = { open_file: { access: 'off' }, read_screen: { reach: 'any' } };
    const sessionLayer: PolicyLayer = { open_file: { access: 'on' } };
    const out = migrateLegacyPolicy({
      global: DEFAULT_TOOL_POLICY,
      byCli: { claude: cliLayer },
      sessions: [{ sessionId: 's1', layer: sessionLayer, cli: 'claude' }],
    });
    const point: AssignmentPoint = { kind: 'session', sessionId: 's1' };
    const state = stateOf([[point, assignmentAt(out, point)]]);
    for (const tool of TOOL_NAMES) {
      const today = todayRule(
        resolvePolicy(tool, {
          session: sessionLayer,
          cli: cliLayer,
          global: DEFAULT_TOOL_POLICY,
        }).policy,
      );
      expect(effectiveAt(state, point, tool), tool).toEqual(today);
    }
    expect(assignmentAt(out, point).exceptions).toEqual([
      { tool: 'read_screen', scope: { kind: 'anywhere' }, rule: { reach: 'any' } },
    ]);
  });

  it('default-equal global layer writes no default assignment', () => {
    const out = migrateLegacyPolicy({ global: DEFAULT_TOOL_POLICY, byCli: {}, sessions: [] });
    expect(out.assignments).toEqual([]);
    expect(out.migratedFrom).toBe('v0.64');
    expect(out.notes).toEqual({ onScreenOnlyOffered: [] });
  });

  it('CLI layer becomes a kind assignment', () => {
    const out = migrateLegacyPolicy({
      global: DEFAULT_TOOL_POLICY,
      byCli: { claude: { open_file: { access: 'off' } } },
      sessions: [],
    });
    expect(out.assignments).toEqual([
      {
        point: { kind: 'cli', cli: 'claude' },
        assignment: {
          profileId: 'worker',
          onScreenOnly: false,
          exceptions: [
            { tool: 'open_file', scope: { kind: 'anywhere' }, rule: { decision: 'deny' } },
          ],
          pinned: ['open_file.access'],
        },
      },
    ]);
  });

  const entriesOf = (
    list: Array<{ point: AssignmentPoint; assignment: Assignment }>,
  ): Map<string, [AssignmentPoint, Assignment]> =>
    new Map(
      list.map((a): [string, [AssignmentPoint, Assignment]] => [
        pointKey(a.point),
        [a.point, a.assignment],
      ]),
    );
  describe('a v0.64 CLI layer pins its fields, as a session layer does', () => {
    const codex = {
      kind: 'session' as const,
      sessionId: 's9',
      handle: 'a',
      launchedCli: 'codex' as const,
      homeFolder: '/w',
      projectId: null,
    };
    const dec = (s: PolicyState) =>
      decide(s, {
        principal: codex,
        tool: 'send_input',
        targets: [],
        masterOn: true,
        toYou: false,
        now: 0,
      }).decision;
    const migratedCliOff = () => {
      const global: GlobalPolicy = { ...DEFAULT_TOOL_POLICY, send_input: { access: 'off' } };
      const out = migrateLegacyPolicy({
        global,
        byCli: { codex: { send_input: { access: 'off' } } },
        sessions: [],
      });
      const cliPoint: AssignmentPoint = { kind: 'cli', cli: 'codex' };
      expect(assignmentAt(out, cliPoint).pinned).toEqual(['send_input.access']);
      return entriesOf(out.assignments);
    };
    const globalOn = (m: Map<string, [AssignmentPoint, Assignment]>) => {
      const writes = propagateLegacyPatch(
        stateOf([...m.values()]),
        { kind: 'default' },
        null,
        'send_input',
        { access: 'on' },
        () => 'codex',
      );
      if (!writes) throw new Error('refused');
      for (const w of writes) m.set(pointKey(w.point), [w.point, w.assignment]);
    };

    it('a codex session stays deny after global on', () => {
      const m = migratedCliOff();
      globalOn(m);
      expect(dec(stateOf([...m.values()]))).toBe('deny');
    });

    it('a codex session stays deny after global on, across a file round-trip', () => {
      const m = migratedCliOff();
      const f = parsePolicyFile(
        serializePolicyFile({
          version: 1,
          profiles: [],
          assignments: [...m.values()].map(([point, assignment]) => ({ point, assignment })),
          overrides: [],
          sessionDenials: [],
          migratedFrom: 'v0.64',
          notes: { onScreenOnlyOffered: [] },
        }),
      );
      if (!f.ok) throw new Error('parse');
      const back = entriesOf(f.file.assignments);
      globalOn(back);
      expect(dec(stateOf([...back.values()]))).toBe('deny');
    });
  });

  it('an empty layer writes no assignment', () => {
    const out = migrateLegacyPolicy({
      global: DEFAULT_TOOL_POLICY,
      byCli: { claude: {} },
      sessions: [{ sessionId: 's1', layer: {}, cli: 'claude' }],
    });
    expect(out.assignments).toEqual([]);
  });

  it('a v0.64 session entry equal to global is pinned, and a later loosening of the default leaves it deny', () => {
    const global: GlobalPolicy = { ...DEFAULT_TOOL_POLICY, send_input: { access: 'off' } };
    const out = migrateLegacyPolicy({
      global,
      byCli: {},
      sessions: [{ sessionId: 's1', layer: { send_input: { access: 'off' } }, cli: null }],
    });
    const sessionPoint: AssignmentPoint = { kind: 'session', sessionId: 's1' };
    const defaultPoint: AssignmentPoint = { kind: 'default' };
    expect(assignmentAt(out, sessionPoint).pinned).toEqual(['send_input.access']);
    const state = stateOf([
      [defaultPoint, assignmentAt(out, defaultPoint)],
      [sessionPoint, assignmentAt(out, sessionPoint)],
    ]);
    const writes = propagateLegacyPatch(
      state,
      defaultPoint,
      null,
      'send_input',
      { access: 'on' },
      () => null,
    );
    if (!writes) throw new Error('refused');
    const assignments = new Map(state.assignments);
    for (const w of writes) assignments.set(pointKey(w.point), w.assignment);
    const decision = decide(
      { ...state, assignments },
      {
        principal: {
          kind: 'session',
          sessionId: 's1',
          handle: 'a',
          launchedCli: null,
          homeFolder: '/w',
          projectId: null,
        },
        tool: 'send_input',
        targets: [],
        masterOn: true,
        toYou: false,
        now: 0,
      },
    ).decision;
    expect(decision).toBe('deny');
  });

  it('pins only the fields the session layer set', () => {
    const out = migrateLegacyPolicy({
      global: DEFAULT_TOOL_POLICY,
      byCli: {},
      sessions: [{ sessionId: 's1', layer: { open_file: { access: 'off' } }, cli: null }],
    });
    expect(assignmentAt(out, { kind: 'session', sessionId: 's1' }).pinned).toEqual([
      'open_file.access',
    ]);
  });

  it('onScreenOnlyOffered lists the migrated leads', () => {
    const out = migrateLegacyPolicy({
      global: DEFAULT_TOOL_POLICY,
      byCli: {},
      sessions: [
        { sessionId: 's1', layer: allOnLayer(), cli: null },
        { sessionId: 's2', layer: { open_file: { access: 'off' } }, cli: null },
        { sessionId: 's3', layer: allOnLayer(), cli: null },
      ],
    });
    expect(out.notes.onScreenOnlyOffered).toEqual(['s1', 's3']);
  });
});

describe('exactness with a non-default global', () => {
  const global: GlobalPolicy = structuredClone(DEFAULT_TOOL_POLICY);
  global.read_screen.reach = 'any';
  global.focus_session.move = 'no';
  global.send_message.access = 'off';
  global.open_file.when = 'always';
  const claudeLayer: PolicyLayer = { send_input: { reach: 'self' } };
  const sessionLayer: PolicyLayer = { open_session: { access: 'on' } };
  const legacy: LegacyPolicy = {
    global,
    byCli: { claude: claudeLayer },
    sessions: [{ sessionId: 's1', layer: sessionLayer, cli: 'claude' }],
  };

  const points: Array<{ point: AssignmentPoint; layers: PolicyLayers }> = [
    { point: { kind: 'default' }, layers: { global } },
    { point: { kind: 'cli', cli: 'claude' }, layers: { cli: claudeLayer, global } },
    {
      point: { kind: 'session', sessionId: 's1' },
      layers: { session: sessionLayer, cli: claudeLayer, global },
    },
  ];

  it('every point resolves every tool and field exactly as today', () => {
    const out = migrateLegacyPolicy(legacy);
    const state = stateOf(points.map(({ point }) => [point, assignmentAt(out, point)]));
    for (const { point, layers } of points) {
      for (const tool of TOOL_NAMES) {
        expect(effectiveAt(state, point, tool), `${pointKey(point)} ${tool}`).toEqual(
          todayRule(resolvePolicy(tool, layers).policy),
        );
      }
    }
  });
});

describe('migration summary provenance', () => {
  it('records explicit layers and their actual converted assignment', () => {
    const result = migrateLegacyPolicy({
      global: DEFAULT_TOOL_POLICY,
      explicitGlobal: { send_input: { access: 'off' } },
      byCli: { claude: { open_session: { access: 'ask' } } },
      sessions: [{ sessionId: 's1', cli: null, layer: { send_input: { access: 'off' } } }],
    });
    expect(result.notes.migrationSummary).toEqual([
      expect.objectContaining({
        point: { kind: 'default' },
        fields: [{ tool: 'send_input', field: 'access', value: 'off' }],
      }),
      expect.objectContaining({
        point: { kind: 'cli', cli: 'claude' },
        fields: [{ tool: 'open_session', field: 'access', value: 'ask' }],
      }),
      expect.objectContaining({
        point: { kind: 'session', sessionId: 's1' },
        fields: [{ tool: 'send_input', field: 'access', value: 'off' }],
      }),
    ]);
    expect(result.notes.migrationSummary?.[1]?.profileId).toBe(
      result.assignments.find((row) => row.point.kind === 'cli')?.assignment.profileId,
    );
  });
  it('does not produce a summary for empty defaults', () => {
    expect(
      migrateLegacyPolicy({ global: DEFAULT_TOOL_POLICY, byCli: {}, sessions: [] }).notes
        .migrationSummary,
    ).toBeUndefined();
  });
});
