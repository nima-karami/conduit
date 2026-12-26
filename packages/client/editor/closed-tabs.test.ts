import { describe, expect, it } from 'vitest';
import { qualify } from '../../workspace/contracts/machine-id';
import {
  CLOSED_TAB_LIMIT,
  type ClosedTab,
  isReopenable,
  nextReopenTarget,
  pushClosedTab,
  toClosedTab,
} from './closed-tabs';
import { docsReducer, initialDocs } from './docs';

const tab = (path: string): ClosedTab => ({ kind: 'file', path, sessionId: 's1' });

describe('closed-tabs stack', () => {
  const select = (stack: ClosedTab[]) =>
    nextReopenTarget(stack, initialDocs, new Set(['s1']), () => true);

  it('classifies reopenable kinds', () => {
    expect(isReopenable({ kind: 'file' })).toBe(true);
    expect(isReopenable({ kind: 'diff' })).toBe(true);
    expect(isReopenable({ kind: 'web' })).toBe(true);
    expect(isReopenable({ kind: 'review' })).toBe(false);
    expect(isReopenable({ kind: 'git-history' })).toBe(false);
    expect(isReopenable({ kind: 'commit-diff' })).toBe(false);
  });

  it('maps a doc to a descriptor only when reopenable', () => {
    expect(toClosedTab({ kind: 'file', path: '/a.ts', sessionId: 's1' })).toEqual({
      kind: 'file',
      path: '/a.ts',
      sessionId: 's1',
    });
    expect(toClosedTab({ kind: 'git-history', path: '@git-history', sessionId: 's1' })).toBeNull();
  });

  it('a scoped diff keeps its scope', () => {
    expect(
      toClosedTab({ kind: 'diff', path: '/a', sessionId: 's1', diffScope: 'unstaged' }),
    ).toEqual({ kind: 'diff', path: '/a', sessionId: 's1', diffScope: 'unstaged' });
    const unscoped = toClosedTab({ kind: 'diff', path: '/a', sessionId: 's1' });
    expect(unscoped).toEqual({ kind: 'diff', path: '/a', sessionId: 's1' });
    expect(unscoped && 'diffScope' in unscoped).toBe(false);
  });

  it('toClosedTab carries the group', () => {
    expect(toClosedTab({ kind: 'file', path: '/a.ts', sessionId: 's1' }, 2)).toEqual({
      kind: 'file',
      path: '/a.ts',
      sessionId: 's1',
      group: 2,
    });
    const noGroup = toClosedTab({ kind: 'file', path: '/a.ts', sessionId: 's1' });
    expect(noGroup && 'group' in noGroup).toBe(false);
  });

  it('pops in LIFO order and shrinks the stack', () => {
    let stack: ClosedTab[] = [];
    stack = pushClosedTab(stack, tab('/a.ts'));
    stack = pushClosedTab(stack, tab('/b.ts'));
    const { target: top, rest } = select(stack);
    expect(top?.tab.path).toBe('/b.ts');
    expect(rest).toHaveLength(1);
    expect(select(rest).target?.tab.path).toBe('/a.ts');
  });

  it('returns null when empty', () => {
    const { target: top, rest } = select([]);
    expect(top).toBeNull();
    expect(rest).toHaveLength(0);
  });

  it('caps the stack, evicting the oldest', () => {
    let stack: ClosedTab[] = [];
    for (let i = 0; i < CLOSED_TAB_LIMIT + 5; i++) stack = pushClosedTab(stack, tab(`/f${i}.ts`));
    expect(stack).toHaveLength(CLOSED_TAB_LIMIT);
    // Oldest survivor is the (5th) entry; the last-pushed is on top.
    expect(stack[0].path).toBe('/f5.ts');
    expect(select(stack).target?.tab.path).toBe(`/f${CLOSED_TAB_LIMIT + 4}.ts`);
  });
});

it('captures the placement and presentation of a closed split diff', () => {
  const closed = toClosedTab(
    { kind: 'diff', path: '/a.ts', sessionId: 's1', diffScope: 'staged', sideBySide: true },
    2,
    { index: 1, preview: true, view: [['diff@staged:/a.ts', { kind: 'scroll', top: 220 }]] },
  );
  expect(closed).toEqual({
    kind: 'diff',
    path: '/a.ts',
    sessionId: 's1',
    diffScope: 'staged',
    sideBySide: true,
    group: 2,
    index: 1,
    preview: true,
    view: [['diff@staged:/a.ts', { kind: 'scroll', top: 220 }]],
  });
});

describe('next reopen target', () => {
  const live = new Set(['s1', 's2']);
  const open = (path: string, sessionId: string) =>
    docsReducer(initialDocs, { type: 'open', kind: 'file', path, sessionId });

  it.each([
    ['closed owner', { ...tab('/stale'), sessionId: 'closed' }, initialDocs, () => true],
    ['already open in the same group', tab('/stale'), open('/stale', 's1'), () => true],
    ['open under another owner', tab('/stale'), open('/stale', 's2'), () => true],
    ['deleted file', tab('/stale'), initialDocs, (path: string) => path !== '/stale'],
  ] as const)('skips a %s and returns the first viable entry', (_label, stale, state, exists) => {
    const result = nextReopenTarget([tab('/oldest'), tab('/viable'), stale], state, live, exists);
    expect(result.target?.tab.path).toBe('/viable');
    expect(result.rest).toEqual([tab('/oldest')]);
  });

  it('uses the updated stack and placement on the next press', () => {
    const stack = [tab('/oldest'), tab('/second'), tab('/first'), tab('/first')];
    const first = nextReopenTarget(stack, initialDocs, live, () => true);
    const second = nextReopenTarget(first.rest, open('/first', 's1'), live, () => true);
    expect([first.target?.tab.path, second.target?.tab.path]).toEqual(['/first', '/second']);
    expect(second.rest).toEqual([tab('/oldest')]);
  });
});

describe('a closed web tab of an agent on another machine', () => {
  it('reopens while another agent has the same address open', () => {
    const path = 'http://localhost:5173/';
    const studio = qualify('11111111-1111-4111-8111-111111111111', 'deploy');
    const laptop = qualify('22222222-2222-4222-8222-222222222222', 'deploy');
    const open = docsReducer(initialDocs, { type: 'open', kind: 'web', path, sessionId: studio });
    const { target } = nextReopenTarget(
      [{ kind: 'web', path, sessionId: laptop }],
      open,
      new Set([studio, laptop]),
      () => true,
    );
    expect(target?.tab.sessionId).toBe(laptop);
  });
});
