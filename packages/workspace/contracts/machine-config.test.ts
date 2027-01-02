import { describe, expect, it } from 'vitest';
import { BUILT_IN_PROFILES } from '../conduit-mcp/policy-profiles';
import { CONFIG_AREAS, CONFIG_FILE_MAX_BYTES, isConfigOp } from './machine-config';

const assignment = { profileId: 'worker', exceptions: [], onScreenOnly: false };
const profile = { ...BUILT_IN_PROFILES[0], id: 'p-role', name: 'Role', builtIn: false };
const set = (edit: unknown, more: object = {}) => ({
  op: 'policy.set',
  baseRev: 'rev',
  edit,
  confirmed: [],
  ...more,
});
const assign = (point: unknown, value: unknown = assignment) =>
  set({ kind: 'assignment', point, assignment: value });
const except = (exception: unknown) =>
  assign({ kind: 'default' }, { ...assignment, exceptions: [exception] });
const anywhere = { tool: 'close_session', scope: { kind: 'anywhere' }, rule: { decision: 'deny' } };

describe('the policy operations', () => {
  it('has an area of its own, so a change of the policy is told', () => {
    expect(CONFIG_AREAS).toContain('policy');
  });

  it.each([
    ['read', { op: 'policy.get' }],
    ['retry', { op: 'policy.retry', baseRev: 'rev' }],
    ['take back', { op: 'grant.revoke', id: 'grant-1' }],
    ['the default', assign({ kind: 'default' })],
    ['one kind of agent', assign({ kind: 'cli', cli: 'codex' })],
    ['another machine', assign({ kind: 'peer', machineId: 'm-1' }, null)],
    ['an exception', except(anywhere)],
    ['a role', set({ kind: 'profile', profile })],
    ['a deleted role', set({ kind: 'delete-profile', profileId: 'p-a', replacement: 'worker' })],
    [
      'both answers',
      { ...assign({ kind: 'default' }), confirmed: ['native_launch', 'agents_lose_access'] },
    ],
  ])('takes %s', (_, op) => {
    expect(isConfigOp(op)).toBe(true);
  });

  it.each([
    ['more than a read', { op: 'policy.get', rev: 'rev' }],
    ['a retry with no revision', { op: 'policy.retry' }],
    ['a revision that is no text', { op: 'policy.retry', baseRev: 1 }],
    ['a permission with no id', { op: 'grant.revoke' }],
    ['an empty id', { op: 'grant.revoke', id: '' }],
    ['a long id', { op: 'grant.revoke', id: 'x'.repeat(65) }],
    ['no edit', set(undefined)],
    ['an unknown edit', set({ kind: 'reset' })],
    ['no list of answers', { ...assign({ kind: 'default' }), confirmed: undefined }],
    ['an unknown answer', { ...assign({ kind: 'default' }), confirmed: ['yes'] }],
    ['a long revision', { ...assign({ kind: 'default' }), baseRev: 'x'.repeat(129) }],
    ['one session', assign({ kind: 'session', sessionId: 's' })],
    ['no point', assign(null)],
    ['an unknown kind of agent', assign({ kind: 'cli', cli: 'emacs' })],
    ['more in a point', assign({ kind: 'default', cli: 'codex' }, null)],
    ['a machine with no id', assign({ kind: 'peer' }, null)],
    ['more in an edit', set({ kind: 'profile', profile, replacement: 'worker' })],
    ['no assignment', set({ kind: 'assignment', point: { kind: 'default' } })],
    ['more in an assignment', assign({ kind: 'default' }, { ...assignment, extra: 1 })],
    ['an unknown tool', except({ ...anywhere, tool: 'rm' })],
    ['more in an exception', except({ ...anywhere, note: 'x' })],
    ['an unknown decision', except({ ...anywhere, rule: { decision: 'maybe' } })],
    ['a built-in role', set({ kind: 'profile', profile: BUILT_IN_PROFILES[0] })],
    ['more in a role', set({ kind: 'profile', profile: { ...profile, path: '/x' } })],
    [
      'an unknown tool in a role',
      set({
        kind: 'profile',
        profile: { ...profile, rules: { ...profile.rules, rm: profile.rules.close_session } },
      }),
    ],
    [
      'more in a rule',
      set({
        kind: 'profile',
        profile: {
          ...profile,
          rules: { ...profile.rules, close_session: { ...profile.rules.close_session, x: 1 } },
        },
      }),
    ],
    [
      'deleting a built-in role',
      set({ kind: 'delete-profile', profileId: 'worker', replacement: 'lead' }),
    ],
    ['no replacement', set({ kind: 'delete-profile', profileId: 'p-a' })],
    [
      'a replacement that is no role',
      set({ kind: 'delete-profile', profileId: 'p-a', replacement: 'x' }),
    ],
  ])('refuses %s', (_, op) => {
    expect(isConfigOp(op)).toBe(false);
  });

  it('takes one edit up to 256 KiB, counted in bytes', () => {
    const edit = (letter: string, bytes: number) => {
      const value = { kind: 'delete-profile', profileId: 'p-', replacement: 'worker' };
      const room = bytes - Buffer.byteLength(JSON.stringify(value));
      return set({ ...value, profileId: `p-${letter.repeat(room / Buffer.byteLength(letter))}` });
    };
    const even = CONFIG_FILE_MAX_BYTES + (CONFIG_FILE_MAX_BYTES % 2);
    expect(isConfigOp(edit('a', CONFIG_FILE_MAX_BYTES))).toBe(true);
    expect(isConfigOp(edit('a', CONFIG_FILE_MAX_BYTES + 1))).toBe(false);
    expect(isConfigOp(edit('é', even + 4))).toBe(false);
  });
});

it('accepts the agents file and the launcher operations used by Settings and New agent', () => {
  expect(isConfigOp({ op: 'file.get', file: 'agents' })).toBe(true);
  expect(isConfigOp({ op: 'file.get', file: 'limits' })).toBe(false);
  expect(isConfigOp({ op: 'launchers.get' })).toBe(true);
  expect(isConfigOp({ op: 'launchers.add', commandLine: 'demo', label: null })).toBe(true);
  expect(isConfigOp({ op: 'launchers.rescan' })).toBe(false);
  expect(isConfigOp({ op: 'launchers.remove', id: 'demo' })).toBe(false);
});

it('accepts only project setup requests that leave target files to the Engine', () => {
  const request = { cli: 'claude', action: 'install', path: '/repo' };
  const plan = (r: object) => isConfigOp({ op: 'projectSetup.plan', request: r });
  expect(isConfigOp({ op: 'projectSetup.get' })).toBe(true);
  expect(plan(request)).toBe(false);
  expect(plan({ ...request, action: 'remove', entryScope: 'local' })).toBe(true);
  for (const change of [
    { file: '/elsewhere' },
    { path: '' },
    { path: 'a\nb' },
    { path: 'a'.repeat(4097) },
    { cli: 'x' },
    { action: 'remove' },
    { entryScope: 'local' },
    { action: 'replace' },
  ])
    expect(plan({ ...request, ...change })).toBe(false);
  expect(isConfigOp({ op: 'projectSetup.apply', planId: 'plan-1' })).toBe(true);
  expect(isConfigOp({ op: 'projectSetup.apply', planId: 'plan-1', path: '/repo' })).toBe(false);
});

describe('policy batch operations', () => {
  const edits = [
    { kind: 'profile', profile },
    { kind: 'assignment', point: { kind: 'session', sessionId: 's1' }, assignment },
  ];
  const review = { op: 'policy.batch.review', requestId: 'review-1', edits };
  const save = {
    ...review,
    op: 'policy.batch.save',
    editToken: 'token',
    digest: 'a'.repeat(64),
    confirmed: [],
  };

  it('accepts mixed role and session rules through the batch while preserving the single-call shape', () => {
    expect(isConfigOp(review)).toBe(true);
    expect(isConfigOp(save)).toBe(true);
    expect(isConfigOp(set(edits[1]))).toBe(false);
  });

  it.each([
    { ...review, edits: [] },
    { ...review, edits: Array.from({ length: 101 }, () => edits[0]) },
    { ...review, requestId: undefined },
    { ...review, edits: [...edits, { ...edits[0], extra: true }] },
    {
      ...review,
      edits: [
        ...edits,
        { kind: 'assignment', point: { kind: 'session', sessionId: '' }, assignment },
      ],
    },
    { ...save, digest: undefined },
    { ...save, digest: 'a'.repeat(65) },
    { ...save, confirmed: ['different'] },
  ])('rejects malformed or unbounded payload %#', (value) => {
    expect(isConfigOp(value)).toBe(false);
  });
});
