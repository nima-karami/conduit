import { describe, expect, it } from 'vitest';
import { isConfigOp } from './machine-config';
import { isPermissionOp } from './machine-permissions';

const assignment = { profileId: 'worker', exceptions: [], onScreenOnly: false };
const at = '2026-12-23T06:00:00.000Z';
const thread = '0198f0a2-1111-7222-8333-444455556666';
const check = (more: object = {}) => ({
  op: 'check',
  baseRev: 'rev',
  sessionId: 's-1',
  intent: { tool: 'close_session', targetSessionId: 's-2' },
  draft: null,
  ...more,
});
const answer = (value: unknown) => ({ op: 'requests.answer', id: 'r-1', answer: value });
const grant = { who: 'session', on: 'target', for: '1h' };

const taken: [string, unknown][] = [
  [
    'a replay draft',
    { op: 'replay', baseRev: 'rev', draft: { point: { kind: 'default' }, assignment } },
  ],
  ['a check of closing', check()],
  ['a check of opening a file', check({ intent: { tool: 'open_file', path: '/work/a.ts' } })],
  [
    'a check with rules not saved yet',
    check({ draft: { point: { kind: 'session', sessionId: 's-1' }, assignment } }),
  ],
  ['a check without a rule', check({ draft: { point: { kind: 'default' }, assignment: null } })],
  ['more time', { op: 'grant.extend', baseRev: 'rev', id: 'g-1', revision: 0 }],
  ['a new start', { op: 'grant.renew', baseRev: 'rev', id: 'g-1', revision: 2 }],
  ['taking back', { op: 'grant.revokeWithUndo', baseRev: 'rev', id: 'g-1', revision: 2 }],
  ['undoing that', { op: 'grant.undo', token: 'token' }],
  ['once', { op: 'activity.allowOnce', id: 'a-1', at }],
  ['native modes', { op: 'native.get' }],
  ['a Codex thread', { op: 'codexThread.get', sessionId: 's-1', generation: 1 }],
  ['linking one', { op: 'codexThread.link', sessionId: 's-1', generation: 1, threadId: thread }],
  ['requests', { op: 'requests.get', state: 'open', cursor: null }],
  ['more requests', { op: 'requests.get', state: 'closed', cursor: { at, id: 'r-1' } }],
  ['a yes', answer({ outcome: 'allowed' })],
  ['a yes for longer', answer({ outcome: 'allowed', grant })],
  ['a no', answer({ outcome: 'denied', reason: 'not now', scope: 'session' })],
];

const refused: [string, unknown][] = [
  ['a missing replay draft', { op: 'replay', baseRev: 'rev', draft: null }],
  ['nothing', null],
  ['an unknown operation', { op: 'grant.make' }],
  ['a check without a revision', check({ baseRev: undefined })],
  ['a check of another tool', check({ intent: { tool: 'send_input', targetSessionId: 's-2' } })],
  ['a check of two things', check({ intent: { tool: 'open_file', path: '/a', x: 1 } })],
  ['a long path', check({ intent: { tool: 'open_file', path: `/${'x'.repeat(512)}` } })],
  ['a path with a line break', check({ intent: { tool: 'open_file', path: '/a\nb' } })],
  [
    'an unknown tool in a rule',
    check({
      draft: {
        point: { kind: 'default' },
        assignment: {
          ...assignment,
          exceptions: [{ tool: 'rm', scope: { kind: 'anywhere' }, rule: { decision: 'deny' } }],
        },
      },
    }),
  ],
  ['a revision below zero', { op: 'grant.extend', baseRev: 'rev', id: 'g-1', revision: -1 }],
  ['no revision of the permission', { op: 'grant.renew', baseRev: 'rev', id: 'g-1' }],
  ['an undo without its token', { op: 'grant.undo', token: '' }],
  ['a time that is none', { op: 'activity.allowOnce', id: 'a-1', at: 'today' }],
  ['generation zero', { op: 'codexThread.get', sessionId: 's-1', generation: 0 }],
  [
    'a thread that is no id',
    { op: 'codexThread.link', sessionId: 's-1', generation: 1, threadId: '../x' },
  ],
  ['an unknown state', { op: 'requests.get', state: 'all', cursor: null }],
  ['more in a cursor', { op: 'requests.get', state: 'open', cursor: { at, id: 'r', x: 1 } }],
  ['an answer of another kind', answer({ outcome: 'approved' })],
  ['an unknown length', answer({ outcome: 'allowed', grant: { ...grant, for: 'forever' } })],
  ['a permission with a no', answer({ outcome: 'denied', grant })],
  ['a long reason', answer({ outcome: 'denied', reason: 'x'.repeat(501) })],
  ['more in an answer', { ...answer({ outcome: 'allowed' }), machine: 'm-2' }],
];

describe('the permission operations of a machine', () => {
  it.each(taken)('takes %s', (_, op) => expect(isPermissionOp(op)).toBe(true));
  it.each(refused)('refuses %s', (_, op) => expect(isPermissionOp(op)).toBe(false));
  it.each(taken)('never comes over an old link: %s', (_, op) => expect(isConfigOp(op)).toBe(false));
});
