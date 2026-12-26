import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Session } from '../../workspace/types';
import { sessionRow } from './palette-state';

const session = (o: Partial<Session> = {}): Session => ({
  id: 'a',
  name: 'api fix',
  agentId: 'claude',
  home: '/w/api',
  roots: [],
  status: 'running',
  createdAt: 0,
  lastActiveAt: 0,
  ...o,
});
const seen = { runtime: { seen: { a: 0 } }, askSessionIds: new Set<string>() };
const said = (o: Partial<Session>) =>
  /aria-label="([^"]*)"/.exec(
    renderToStaticMarkup(sessionRow(session(o), [], null, seen).icon),
  )?.[1];

describe('a session’s search row', () => {
  it('names the state on its mark, as the Editor’s list reads it', () => {
    expect(said({})).toBe('Idle');
    expect(said({ busy: true })).toBe('Working');
    expect(said({ attentionReason: 'blocked' })).toBe('Needs you');
    expect(said({ completions: 1 })).toBe('Done');
    expect(said({ status: 'exited' })).toBe('Ended');
  });

  it('marks only the session the person is already in', () => {
    expect(sessionRow(session(), [], 'a', null).current).toBe(true);
    expect(sessionRow(session(), [], 'b', null).current).toBe(false);
  });
});
