import { qualify } from '@conduit/workspace/contracts/machine-id';
import { describe, expect, it } from 'vitest';
import type { SessionStatus } from '../../workspace/types';
import { nextRanPaneKeys, terminalPaneMounts } from './terminal-pane-mounts';

interface S {
  id: string;
  status: SessionStatus;
}
const s = (id: string, status: SessionStatus): S => ({ id, status });
const keyOf = (x: S) => `${x.id}:0`;
const mounts = (sessions: S[], shown: string[], ran: string[]) =>
  terminalPaneMounts(sessions, { shown: new Set(shown), ran: new Set(ran), keyOf }).map(
    (m) => `${m.session.id}:${m.mode}`,
  );

describe('terminalPaneMounts', () => {
  it('mounts every running session in run mode, shown or not', () => {
    expect(mounts([s('a', 'running'), s('b', 'running')], ['a'], [])).toEqual(['a:run', 'b:run']);
  });

  it('leaves a remote terminal unopened until the person chooses its session', () => {
    const far = qualify('00000000-0000-4000-8000-000000000000', 'far');
    const sessions = [s('local', 'running'), s(far, 'running')];
    expect(mounts(sessions, ['local'], [])).toEqual(['local:run']);
    expect(mounts(sessions, [far], [])).toEqual(['local:run', `${far}:run`]);
    expect(mounts(sessions, ['local'], [`${far}:0`])).toEqual(['local:run', `${far}:run`]);
  });

  it('mounts an exited session that ran here only while it is shown, in view mode', () => {
    const sessions = [s('a', 'exited'), s('b', 'exited')];
    expect(mounts(sessions, ['a'], ['a:0', 'b:0'])).toEqual(['a:view']);
    expect(mounts(sessions, ['b'], ['a:0', 'b:0'])).toEqual(['b:view']);
    // The split session counts as shown too.
    expect(mounts(sessions, ['a', 'b'], ['a:0', 'b:0'])).toEqual(['a:view', 'b:view']);
    expect(mounts(sessions, [], ['a:0', 'b:0'])).toEqual([]);
  });

  it('shows what an exited session printed, also when this window never saw it run', () => {
    expect(mounts([s('a', 'exited')], ['a'], [])).toEqual(['a:view']);
    expect(mounts([s('a', 'exited')], [], [])).toEqual([]);
  });

  it('never mounts a stale session', () => {
    expect(mounts([s('a', 'stale')], ['a'], ['a:0'])).toEqual([]);
  });

  it('keeps session order', () => {
    const sessions = [s('a', 'running'), s('b', 'exited'), s('c', 'running')];
    expect(mounts(sessions, ['b'], ['b:0'])).toEqual(['a:run', 'b:view', 'c:run']);
  });
});

describe('nextRanPaneKeys', () => {
  it('adds the mounted keys and keeps earlier ones while a session still has that key', () => {
    const next = nextRanPaneKeys(new Set(['a:0', 'gone:0', 'b:0']), ['c:0'], ['a:0', 'b:1', 'c:0']);
    expect([...next].sort()).toEqual(['a:0', 'c:0']);
  });

  it('a session switched away from keeps its key, so switching back remounts it', () => {
    const ran = nextRanPaneKeys(new Set(), ['a:0'], ['a:0', 'b:0']);
    const away = nextRanPaneKeys(ran, ['b:0'], ['a:0', 'b:0']);
    expect(away.has('a:0')).toBe(true);
    expect(
      terminalPaneMounts([s('a', 'exited')], { shown: new Set(['a']), ran: away, keyOf }).map(
        (m) => m.mode,
      ),
    ).toEqual(['view']);
  });
});
