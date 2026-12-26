import { describe, expect, it } from 'vitest';
import {
  type GrantsFile,
  type PolicyFile,
  parseGrantsFile,
  parsePolicyBackup,
  parsePolicyFile,
  serializeGrantsFile,
  serializePolicyFile,
  validatePolicyAssignment,
  validatePolicyProfile,
} from './policy-file';
import { OBSERVER } from './policy-profiles';
import type { Decision, ToolRule } from './policy-types';
import { TOOL_NAMES, type ToolName } from './tool-policy';

const rule = (decision: Decision = 'allow'): ToolRule => ({
  decision,
  when: null,
  reach: null,
  move: null,
});

function rulesFor(decision: Decision = 'allow'): Record<ToolName, ToolRule> {
  const out: Partial<Record<ToolName, ToolRule>> = {};
  for (const tool of TOOL_NAMES) out[tool] = rule(decision);
  return out as Record<ToolName, ToolRule>;
}

const validFile = (): PolicyFile => ({
  version: 2,
  profiles: [{ id: 'p-1', name: 'Mine', builtIn: false, rules: rulesFor('ask') }],
  assignments: [
    {
      point: { kind: 'cli', cli: 'claude' },
      assignment: {
        profileId: 'worker',
        exceptions: [
          {
            tool: 'send_message',
            scope: { kind: 'folder', path: '/w' },
            rule: { decision: 'deny' },
          },
          { tool: 'open_file', scope: { kind: 'path', path: '/w/a.ts' }, rule: { when: 'always' } },
          { tool: 'read_inbox', scope: { kind: 'space', projectId: 'p1' }, rule: { move: 'no' } },
          { tool: 'list_agents', scope: { kind: 'session', sessionId: 's1' }, rule: {} },
          { tool: 'focus_session', scope: { kind: 'anywhere' }, rule: { reach: 'any' } },
        ],
        onScreenOnly: true,
      },
    },
    {
      point: { kind: 'peer', machineId: 'm-9' },
      assignment: { profileId: 'lead', exceptions: [], onScreenOnly: false },
    },
    {
      point: { kind: 'session', sessionId: 's1' },
      assignment: { profileId: 'p-1', exceptions: [], onScreenOnly: false },
    },
    {
      point: { kind: 'default' },
      assignment: { profileId: 'observer', exceptions: [], onScreenOnly: false },
    },
  ],
  overrides: [
    {
      id: 'o1',
      sessionId: 's1',
      tool: 'open_file',
      target: { sessionId: null, path: '/w/override.ts', folder: '/w', projectId: null },
      createdAt: '2026-11-14T12:00:00.000Z',
    },
  ],
  migratedFrom: 'v0.64',
  notes: { onScreenOnlyOffered: ['s1'] },
});

// Links' machine tools are gone; a file written before still names them (owner decision: no data lost).
describe('a file that names a removed tool', () => {
  const retired = { tool: 'connect_machine', scope: { kind: 'anywhere' }, rule: {} };

  it('keeps the rest of the policy and drops what named the tool', () => {
    const file = validFile();
    const written = structuredClone(file) as unknown as {
      assignments: { assignment: { exceptions: unknown[] } }[];
      overrides: unknown[];
    };
    written.assignments[0].assignment.exceptions.push(retired);
    written.overrides.push({ ...file.overrides[0], id: 'o2', tool: 'disconnect_machine' });
    const parsed = parsePolicyFile(JSON.stringify(written));
    expect(parsed).toEqual(parsePolicyFile(serializePolicyFile(file)));
    expect(parsed.ok).toBe(true);
  });

  it('still refuses a tool that never existed', () => {
    const file = validFile();
    const written = { ...file, overrides: [{ ...file.overrides[0], tool: 'no_such_tool' }] };
    expect(parsePolicyFile(JSON.stringify(written))).toEqual({ ok: false, reason: 'corrupt' });
  });
});

describe('policy file', () => {
  it('identifies a duplicate profile safely', () => {
    const file = validFile();
    const profile = { ...file.profiles[0], id: `p-bad\n${'x'.repeat(200)}` };
    expect(parsePolicyFile(JSON.stringify({ ...file, profiles: [profile, profile] }))).toEqual({
      ok: false,
      reason: 'corrupt',
      duplicateProfileId: `p-bad${'x'.repeat(59)}`,
    });
  });

  it('removes Unicode category C and truncates on code point boundaries', () => {
    const file = validFile();
    const profile = { ...file.profiles[0], id: `p-\u202e\ud800${'a'.repeat(61)}😀tail` };
    expect(parsePolicyFile(JSON.stringify({ ...file, profiles: [profile, profile] }))).toEqual({
      ok: false,
      reason: 'corrupt',
      duplicateProfileId: `p-${'a'.repeat(61)}😀`,
    });
  });

  it.each([1, 2])('refuses ambiguous profile IDs in local policy v%s', (version) => {
    const file = validFile();
    const profile = file.profiles[0];
    expect(
      parsePolicyFile(
        JSON.stringify({
          ...file,
          version,
          profiles: [profile, { ...profile, name: 'Duplicate' }],
        }),
      ),
    ).toEqual({ ok: false, reason: 'corrupt', duplicateProfileId: 'p-1' });
  });

  it('rejects native authority injected into a v1 file and reads vetted v2 modes', () => {
    const file = validFile();
    const native = {
      ...file,
      profiles: file.profiles.map((profile) => ({
        ...profile,
        nativeModes: { claude: 'plan', codex: 'read-only' },
      })),
      assignments: file.assignments.map((entry) =>
        entry.point.kind === 'default'
          ? { ...entry, assignment: { ...entry.assignment, applyNative: true } }
          : entry,
      ),
    };
    expect(parsePolicyFile(JSON.stringify({ ...native, version: 1 }))).toEqual({
      ok: false,
      reason: 'corrupt',
    });
    expect(parsePolicyFile(JSON.stringify({ ...native, version: 2 }))).toEqual({
      ok: true,
      file: { ...native, version: 2, sessionDenials: [] },
    });
    for (const point of [
      { kind: 'peer', machineId: 'm-9' },
      { kind: 'cli', cli: 'cursor' },
    ]) {
      expect(
        validatePolicyAssignment(point, {
          profileId: 'observer',
          exceptions: [],
          onScreenOnly: false,
          applyNative: true,
        }),
      ).toBeNull();
    }
  });

  it('round-trips a policy file', () => {
    const file = validFile();
    const text = serializePolicyFile(file);
    expect(text).toBe(`${JSON.stringify(file, null, 2)}\n`);
    expect(parsePolicyFile(text)).toEqual({ ok: true, file: { ...file, sessionDenials: [] } });
  });

  it('round-trips pinned on a session assignment, and rejects a non-string pin', () => {
    const file = validFile();
    file.assignments.push({
      point: { kind: 'session', sessionId: 's1' },
      assignment: {
        profileId: 'worker',
        exceptions: [],
        onScreenOnly: false,
        pinned: ['send_input.access'],
      },
    });
    const text = serializePolicyFile(file);
    expect(parsePolicyFile(text)).toEqual({ ok: true, file: { ...file, sessionDenials: [] } });
    const raw: { assignments: Array<{ assignment: { pinned?: unknown } }> } = JSON.parse(text);
    raw.assignments[raw.assignments.length - 1].assignment.pinned = [1];
    expect(parsePolicyFile(JSON.stringify(raw))).toEqual({ ok: false, reason: 'corrupt' });
  });

  it('normalises pins on read: the default point carries none, cli and session keep theirs, sorted and unique', () => {
    const file = validFile();
    file.assignments = [
      {
        point: { kind: 'default' },
        assignment: {
          profileId: 'worker',
          exceptions: [],
          onScreenOnly: false,
          pinned: ['send_input.access'],
        },
      },
      {
        point: { kind: 'cli', cli: 'claude' },
        assignment: {
          profileId: 'worker',
          exceptions: [],
          onScreenOnly: false,
          pinned: ['send_input.access', 'open_file.access', 'send_input.access'],
        },
      },
      {
        point: { kind: 'session', sessionId: 's1' },
        assignment: {
          profileId: 'worker',
          exceptions: [],
          onScreenOnly: false,
          pinned: ['send_input.access', 'open_file.access', 'send_input.access'],
        },
      },
    ];
    const parsed = parsePolicyFile(serializePolicyFile(file));
    if (!parsed.ok) throw new Error('unreadable');
    expect(parsed.file.assignments[0]?.assignment).not.toHaveProperty('pinned');
    const pinsExpected = ['open_file.access', 'send_input.access'];
    expect(parsed.file.assignments[1]?.assignment.pinned).toEqual(pinsExpected);
    expect(parsed.file.assignments[2]?.assignment.pinned).toEqual(pinsExpected);
  });

  it('corrupt → corrupt, version 4 → newer', () => {
    expect(parsePolicyFile('{not json')).toEqual({ ok: false, reason: 'corrupt' });
    expect(parsePolicyFile('[]')).toEqual({ ok: false, reason: 'corrupt' });
    expect(parsePolicyFile('{"version":"1"}')).toEqual({ ok: false, reason: 'corrupt' });
    expect(parsePolicyFile('{"version":0}')).toEqual({ ok: false, reason: 'corrupt' });
    expect(parsePolicyFile('{"version":4}')).toEqual({ ok: false, reason: 'newer' });
    const newer = serializePolicyFile(validFile()).replace('"version": 2', '"version": 4');
    expect(parsePolicyFile(newer)).toEqual({ ok: false, reason: 'newer' });
  });

  it('an invalid entry makes the whole file corrupt', () => {
    const valid = serializePolicyFile(validFile());
    expect(parsePolicyFile(valid).ok).toBe(true);
    const mutations: Array<[string, string, string]> = [
      ['profile id', '"id": "p-1"', '"id": "custom"'],
      ['decision', '"decision": "ask"', '"decision": "maybe"'],
      ['exception when', '"when": "always"', '"when": "never"'],
      ['scope kind', '"kind": "folder"', '"kind": "galaxy"'],
      ['point cli', '"cli": "claude"', '"cli": "vim"'],
      ['point kind', '"kind": "default"', '"kind": "global"'],
      ['exception tool', '"tool": "send_message"', '"tool": "nope"'],
      ['override tool', '"tool": "open_file"', '"tool": "open_terminal_now"'],
      ['migratedFrom', '"migratedFrom": "v0.64"', '"migratedFrom": "v0.9"'],
      ['onScreenOnly type', '"onScreenOnly": true', '"onScreenOnly": "yes"'],
      ['override path type', '"path": "/w/override.ts"', '"path": 5'],
      ['override folder type', '"folder": "/w"', '"folder": 5'],
      ['override createdAt', '"createdAt": "2026-11-14T12:00:00.000Z"', '"createdAt": "yesterday"'],
    ];
    for (const [label, from, to] of mutations) {
      const text = valid.replace(from, to);
      expect(text, label).not.toBe(valid);
      expect(parsePolicyFile(text), label).toEqual({ ok: false, reason: 'corrupt' });
    }
  });

  const validGrants = (): GrantsFile => ({
    version: 1,
    grants: [
      {
        id: 'g1',
        who: { kind: 'session', sessionId: 's1' },
        tool: 'send_message',
        on: { kind: 'anywhere' },
        for: 'session-end',
        anchorSessionId: 's1',
        createdAt: '2026-11-14T12:00:00.000Z',
        expiresAt: null,
        lastUsedAt: '2026-11-14T12:05:00.000Z',
        state: 'active',
        endedAt: null,
        requestId: null,
      },
      {
        id: 'g2',
        who: { kind: 'cli', cli: 'codex' },
        tool: 'read_inbox',
        on: { kind: 'folder', path: '/w' },
        for: '1h',
        anchorSessionId: null,
        createdAt: '2026-11-14T12:00:00.000Z',
        expiresAt: '2026-11-14T13:00:00.000Z',
        lastUsedAt: null,
        state: 'expired',
        endedAt: '2026-11-14T13:00:00.000Z',
        requestId: 'r1',
      },
      {
        id: 'g3',
        who: { kind: 'peer', machineId: 'm-9' },
        tool: 'open_file',
        on: { kind: 'path', path: '/w/a.ts' },
        for: 'until-revoked',
        anchorSessionId: null,
        createdAt: '2026-11-14T12:00:00.000Z',
        expiresAt: null,
        lastUsedAt: null,
        state: 'revoked',
        endedAt: '2026-11-14T12:30:00.000Z',
        requestId: null,
      },
    ],
  });

  it('round-trips a grants file', () => {
    const file = validGrants();
    const text = serializeGrantsFile(file);
    expect(text).toBe(`${JSON.stringify(file, null, 2)}\n`);
    expect(parseGrantsFile(text)).toEqual({ ok: true, file });
  });

  it('drops a grant that names a removed tool and keeps the others', () => {
    const file = validGrants();
    const written = {
      ...file,
      grants: [...file.grants, { ...file.grants[0], id: 'g9', tool: 'connect_machine' }],
    };
    expect(parseGrantsFile(JSON.stringify(written))).toEqual({ ok: true, file });
  });

  it('validates optional grant lifecycle fields without inventing legacy values', () => {
    const file = validGrants();
    const legacy = parseGrantsFile(serializeGrantsFile(file));
    expect(legacy.ok && legacy.file.grants[0].useCount).toBeUndefined();
    Object.assign(file.grants[0], {
      useCount: 0,
      lifecycleRevision: 0,
      lastConsentedAt: '2026-11-14T12:00:00.000Z',
    });
    expect(parseGrantsFile(serializeGrantsFile(file))).toEqual({ ok: true, file });
    for (const [field, value] of [
      ['useCount', -1],
      ['useCount', 1.5],
      ['lifecycleRevision', Number.MAX_SAFE_INTEGER + 1],
      ['lastConsentedAt', 'bad'],
    ] as const) {
      const invalid = structuredClone(file);
      Object.assign(invalid.grants[0], { [field]: value });
      expect(parseGrantsFile(serializeGrantsFile(invalid))).toEqual({
        ok: false,
        reason: 'corrupt',
      });
    }
  });

  it('grants file: invalid grant → corrupt, version 2 → newer', () => {
    const valid = serializeGrantsFile(validGrants());
    expect(parseGrantsFile(valid).ok).toBe(true);
    const mutations: Array<[string, string, string]> = [
      ['state', '"state": "active"', '"state": "frozen"'],
      ['for', '"for": "1h"', '"for": "2h"'],
      ['createdAt', '"createdAt": "2026-11-14T12:00:00.000Z"', '"createdAt": "yesterday"'],
      ['who kind', '"kind": "cli"', '"kind": "robot"'],
      ['tool', '"tool": "read_inbox"', '"tool": "nope"'],
      ['requestId type', '"requestId": "r1"', '"requestId": 4'],
      ['endedAt', '"endedAt": "2026-11-14T13:00:00.000Z"', '"endedAt": "later"'],
      ['who cli value', '"cli": "codex"', '"cli": "vim"'],
      ['ended grant with null endedAt', '"endedAt": "2026-11-14T13:00:00.000Z"', '"endedAt": null'],
      ['active grant with endedAt', '"endedAt": null', '"endedAt": "2026-11-14T12:10:00.000Z"'],
    ];
    for (const [label, from, to] of mutations) {
      const text = valid.replace(from, to);
      expect(text, label).not.toBe(valid);
      expect(parseGrantsFile(text), label).toEqual({ ok: false, reason: 'corrupt' });
    }
    expect(parseGrantsFile(valid.replace('"version": 1', '"version": 2'))).toEqual({
      ok: false,
      reason: 'newer',
    });
  });

  it('an unknown field is kept', () => {
    const policy = serializePolicyFile(validFile());
    const policyExtras: Array<[string, string, string]> = [
      ['"version": 2,', '"version": 2,\n  "extra": true,', '"extra": true'],
      ['"id": "p-1"', '"id": "p-1", "futureField": 1', '"futureField": 1'],
      ['"onScreenOnly": true', '"onScreenOnly": true, "futureField": "x"', '"futureField": "x"'],
    ];
    for (const [from, to, kept] of policyExtras) {
      const first = parsePolicyFile(policy.replace(from, to));
      expect(first.ok, from).toBe(true);
      if (!first.ok) continue;
      const text = serializePolicyFile(first.file);
      expect(text, from).toContain(kept);
      expect(parsePolicyFile(text), from).toEqual(first);
    }
    const grants = serializeGrantsFile(validGrants());
    const first = parseGrantsFile(
      grants.replace('"requestId": "r1"', '"requestId": "r1", "extra": 1'),
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const text = serializeGrantsFile(first.file);
    expect(text).toContain('"extra": 1');
    expect(parseGrantsFile(text)).toEqual(first);
  });

  it('a profile missing a newer tool parses with that tool at Observer', () => {
    const raw = JSON.parse(serializePolicyFile(validFile()));
    delete raw.profiles[0].rules.open_file;
    raw.profiles[0].rules.future_tool = { decision: 'deny', when: null, reach: null, move: null };
    const parsed = parsePolicyFile(JSON.stringify(raw));
    const rules = parsed.ok ? parsed.file.profiles[0].rules : null;
    expect(rules?.open_file).toEqual(OBSERVER.rules.open_file);
    expect(rules?.open_file.decision).toBe('deny');
    expect(rules?.list_sessions).toEqual(rulesFor('ask').list_sessions);
    expect(rules && 'future_tool' in rules).toBe(false);
  });

  it('mutating a parsed filled rule leaves OBSERVER unchanged', () => {
    const raw = JSON.parse(serializePolicyFile(validFile()));
    delete raw.profiles[0].rules.open_file;
    const parsed = parsePolicyFile(JSON.stringify(raw));
    expect(parsed.ok).toBe(true);
    const before = { ...OBSERVER.rules.open_file };
    if (parsed.ok) parsed.file.profiles[0].rules.open_file.decision = 'allow';
    expect(OBSERVER.rules.open_file).toEqual(before);
  });
});

describe('policy file rev', () => {
  it('a file without rev parses with no rev, which the service reads as 0', () => {
    const parsed = parsePolicyFile(serializePolicyFile(validFile()));
    expect(parsed.ok && parsed.file.rev).toBeUndefined();
  });

  it('keeps rev through parse and serialize', () => {
    const parsed = parsePolicyFile(serializePolicyFile({ ...validFile(), rev: 7 }));
    if (!parsed.ok) throw new Error('expected a readable file');
    expect(parsed.file.rev).toBe(7);
    expect(JSON.parse(serializePolicyFile(parsed.file)).rev).toBe(7);
  });

  it.each([-1, 1.5, '3', null])('a rev of %j is corrupt, not read as 0', (rev) => {
    const raw = JSON.parse(serializePolicyFile(validFile()));
    raw.rev = rev;
    expect(parsePolicyFile(JSON.stringify(raw))).toEqual({ ok: false, reason: 'corrupt' });
  });
});

describe('local owner edit validators', () => {
  it('rejects builtin edits, incomplete rules, invalid values and unprintable names', () => {
    const profile = { ...structuredClone(OBSERVER), id: 'p-copy', name: 'Copy', builtIn: false };
    expect(validatePolicyProfile(profile)).toEqual(profile);
    const circular: Record<string, unknown> = { ...profile };
    circular.extra = circular;
    expect(validatePolicyProfile(circular)).toBeNull();
    expect(validatePolicyProfile(OBSERVER)).toBeNull();
    expect(validatePolicyProfile({ ...profile, builtIn: true })).toBeNull();
    expect(validatePolicyProfile({ ...profile, name: '' })).toBeNull();
    expect(validatePolicyProfile({ ...profile, name: 'x'.repeat(81) })).toBeNull();
    expect(validatePolicyProfile({ ...profile, rules: {} })).toBeNull();
    expect(
      validatePolicyProfile({
        ...profile,
        rules: { ...profile.rules, open_file: { ...profile.rules.open_file, when: 'sometimes' } },
      }),
    ).toBeNull();
  });

  it('validates local scopes and limits and normalizes pins defensively', () => {
    const assignment = {
      profileId: 'worker',
      exceptions: [
        {
          tool: 'open_file',
          scope: { kind: 'session', sessionId: 's1' },
          rule: { decision: 'deny' },
        },
      ],
      onScreenOnly: false,
      pinned: ['open_file.access', 'open_file.access'],
    };
    const entry = validatePolicyAssignment({ kind: 'session', sessionId: 's1' }, assignment);
    expect(entry?.assignment.pinned).toEqual(['open_file.access']);
    expect(entry?.assignment).not.toBe(assignment);
    expect(validatePolicyAssignment({ kind: 'cli', cli: 'fake' }, assignment)).toBeNull();
    expect(
      validatePolicyAssignment(
        { kind: 'default' },
        {
          ...assignment,
          exceptions: [
            {
              tool: 'open_file',
              scope: { kind: 'path', path: 'x'.repeat(1025) },
              rule: { decision: 'deny' },
            },
          ],
        },
      ),
    ).toBeNull();
    expect(
      validatePolicyAssignment({ kind: 'default' }, { ...assignment, onScreenOnly: 'yes' }),
    ).toBeNull();
    expect(
      validatePolicyAssignment({ kind: 'default' }, assignment)?.assignment.pinned,
    ).toBeUndefined();
  });
});

it('reads protective v3 session denials and rejects a marker as a primary', () => {
  const denial = {
    id: 'd1',
    requestId: 'r1',
    sessionId: 's1',
    tool: 'open_file',
    createdAt: '2026-11-14T12:00:00.000Z',
  };
  const parsed = parsePolicyFile(
    JSON.stringify({ ...validFile(), version: 3, sessionDenials: [denial] }),
  );
  expect(parsed.ok && parsed.file.version).toBe(3);
  expect(parsePolicyFile(JSON.stringify({ version: 3, kind: 'recovery-unavailable' })).ok).toBe(
    false,
  );
});

it('accepts only the exact recovery marker and validates v3 denials', () => {
  expect(parsePolicyBackup(JSON.stringify({ version: 3, kind: 'recovery-unavailable' }))).toEqual({
    kind: 'recovery-unavailable',
  });
  expect(
    parsePolicyBackup(JSON.stringify({ version: 3, kind: 'recovery-unavailable', extra: true })),
  ).toEqual({ kind: 'bad', reason: 'corrupt' });
  expect(parsePolicyFile(JSON.stringify({ ...validFile(), version: 3 }))).toEqual({
    ok: false,
    reason: 'corrupt',
  });
  expect(
    parsePolicyFile(JSON.stringify({ ...validFile(), version: 3, sessionDenials: [{ id: 'd' }] })),
  ).toEqual({ ok: false, reason: 'corrupt' });
});

it.each([
  '0',
  '2026-11-14',
  '2026-11-14T12:00:00Z',
  '2026-02-30T12:00:00.000Z',
  '2026-11-14T12:00:00.000+00:00',
])('rejects noncanonical denial timestamp %s', (createdAt) => {
  const denial = { id: 'd', requestId: 'r', sessionId: 's', tool: 'open_session', createdAt };
  expect(
    parsePolicyFile(JSON.stringify({ ...validFile(), version: 3, sessionDenials: [denial] })),
  ).toEqual({ ok: false, reason: 'corrupt' });
});
