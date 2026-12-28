import { describe, expect, it } from 'vitest';
import { HUMAN_HANDLE } from '../../../../packages/workspace/conduit-mcp/types';
import {
  captureTargets,
  isRemoteParentOf,
  resolveTargets,
  type TargetCaller,
  type TargetDeps,
} from './policy-targets';

const SESSIONS: Record<string, { id: string; cwd: string | null; projectId: string | null }> = {
  alpha: { id: 's-alpha', cwd: '/w/a', projectId: 'p1' },
  beta: { id: 's-beta', cwd: '/w/b', projectId: 'p1' },
};
const CHILDREN = [{ id: 's-child', cwd: '/w/c', projectId: 'p1' }];

const deps: TargetDeps = {
  sessionByHandle: (h) => SESSIONS[h] ?? Object.values(SESSIONS).find((x) => x.id === h) ?? null,
  childrenOf: () => CHILDREN,
  realPath: (p) => (p === '/link' ? '/real' : p.startsWith('/w/') || p === '/gone' ? p : null),
  placeOf: (p) => (p === '/link/new' ? '/real/new' : p.startsWith('/lost') ? null : p),
};
const caller: TargetCaller = { sessionId: 's-caller', home: '/w/a' };

describe('resolveTargets', () => {
  it('close_session(handles) gives one target per session', () => {
    const targets = resolveTargets(
      'close_session',
      { sessions: ['alpha', 'beta', 'ghost'] },
      caller,
      deps,
    );
    expect(targets).toEqual([
      { sessionId: 's-alpha', path: null, folder: '/w/a', projectId: 'p1' },
      { sessionId: 's-beta', path: null, folder: '/w/b', projectId: 'p1' },
    ]);
  });

  it("close_session children:true targets the caller's children", () => {
    const targets = resolveTargets(
      'close_session',
      { children: true, sessions: ['alpha'] },
      caller,
      deps,
    );
    expect(targets.map((t) => t.sessionId)).toEqual(['s-child', 's-alpha']);
    const none = resolveTargets('close_session', { sessions: ['alpha'] }, caller, deps);
    expect(none.map((t) => t.sessionId)).toEqual(['s-alpha']);
  });

  it('sessions on other machines beside local ones are a target that only general rules match', () => {
    const elsewhere = { sessionId: null, path: null, folder: null, projectId: null };
    const listed = { sessions: ['alpha', 'ghost@desk', 'other@desk'] };
    expect(resolveTargets('close_session', listed, caller, deps).slice(1)).toEqual([elsewhere]);
    const away = { ...deps, hasChildrenAway: () => true };
    expect(resolveTargets('close_session', { children: true }, caller, away).slice(1)).toEqual([
      elsewhere,
    ]);
  });

  it('a routed open names no folder target here: its path is on another machine (CON-40 S3)', () => {
    expect(resolveTargets('open_session', { machine: 'desk', path: '/w/a' }, caller, deps)).toEqual(
      [],
    );
    expect(
      resolveTargets(
        'open_terminal',
        { machine: 'desk', path: '/w/a', command: 'x' },
        caller,
        deps,
      ),
    ).toEqual([]);
    expect(
      resolveTargets('open_session', { path: '/w/a' }, caller, deps).map((t) => t.folder),
    ).toEqual(['/w/a']);
  });

  it('attach_folder gives a real-path folder target', () => {
    expect(resolveTargets('attach_folder', { path: '/link' }, caller, deps)).toEqual([
      { sessionId: null, path: '/real', folder: '/real', projectId: null },
    ]);
  });

  it("attach_folder to a session on another machine names no folder here (its folder is that machine's to check)", () => {
    expect(
      resolveTargets('attach_folder', { path: '/link', session: 'h@box' }, caller, deps),
    ).toEqual([]);
  });

  it('attach_folder also targets the session named by its session arg', () => {
    const targets = resolveTargets(
      'attach_folder',
      { path: '/link', session: 'beta' },
      caller,
      deps,
    );
    expect(targets.map((t) => [t.sessionId, t.path])).toEqual([
      ['s-beta', null],
      [null, '/real'],
    ]);
  });

  it('a relative path resolves against the caller home', () => {
    expect(resolveTargets('open_file', { path: 'src/x.ts' }, caller, deps)).toEqual([
      { sessionId: null, path: '/w/a/src/x.ts', folder: '/w/a/src', projectId: null },
    ]);
  });

  it('a relative path with no caller home yields no target', () => {
    const homeless: TargetCaller = { sessionId: 's-caller', home: null };
    expect(resolveTargets('open_file', { path: 'src/x.ts' }, homeless, deps)).toEqual([]);
  });

  it('an absolute path is normalised before the real path lookup', () => {
    expect(resolveTargets('open_file', { path: '/w/a/../b/new.ts' }, caller, deps)).toEqual([
      { sessionId: null, path: '/w/b/new.ts', folder: '/w/b', projectId: null },
    ]);
  });

  it('a session lookup result supplies the target metadata', () => {
    expect(resolveTargets('close_session', { session: 's-beta' }, caller, deps)).toEqual([
      { sessionId: 's-beta', path: null, folder: '/w/b', projectId: 'p1' },
    ]);
  });

  it('a path that does not resolve keeps its absolute form', () => {
    expect(resolveTargets('attach_folder', { path: '/gone/x' }, caller, deps)).toEqual([
      { sessionId: null, path: '/gone/x', folder: '/gone/x', projectId: null },
    ]);
  });

  it('open_file target folder is the parent directory', () => {
    expect(resolveTargets('open_file', { path: '/w/a/src/x.ts' }, caller, deps)).toEqual([
      { sessionId: null, path: '/w/a/src/x.ts', folder: '/w/a/src', projectId: null },
    ]);
  });

  it('open_url has no targets', () => {
    expect(resolveTargets('open_url', { url: 'https://example.com' }, caller, deps)).toEqual([]);
  });

  it('send_message excludes you', () => {
    const asked: string[] = [];
    const recording: TargetDeps = {
      ...deps,
      sessionByHandle: (h) => {
        asked.push(h);
        return deps.sessionByHandle(h);
      },
    };
    const targets = resolveTargets(
      'send_message',
      { to: ['alpha', HUMAN_HANDLE], body: 'hi' },
      caller,
      recording,
    );
    expect(targets.map((t) => t.sessionId)).toEqual(['s-alpha']);
    expect(asked).toEqual(['alpha']);
  });
});

describe('captureTargets', () => {
  it('detects removal of a captured canonical target', () => {
    let present = true;
    const snapshot = captureTargets('open_session', { path: '/link' }, caller, {
      ...deps,
      realPath: (p) => (present && (p === '/link' || p === '/real') ? '/real' : null),
    });

    expect(snapshot.boundPath('/link')).toBe('/real');
    expect(snapshot.changedPath()).toBeNull();
    present = false;
    expect(snapshot.changedPath()).toBe('/real');
  });
});

describe('a path the system has no real path for', () => {
  const capture = (path: string) => captureTargets('open_session', { path }, caller, deps);

  it('judges a missing folder where it would be, not by the link on its way', () => {
    const snapshot = capture('/link/new');
    expect(snapshot.targets).toMatchObject([{ path: '/real/new', folder: '/real/new' }]);
    expect(snapshot.unplacedPath()).toBeNull();
  });

  it('names one that is there and has no place', () => {
    expect(capture('/lost/x').unplacedPath()).toBe('/lost/x');
    expect(capture('/link').unplacedPath()).toBeNull();
  });
});

describe('isRemoteParentOf: a remote principal reaches only the sessions it is the parent of', () => {
  const lead = { kind: 'remote' as const, handle: 'claude-3', machineId: 'm-0000000a' };

  it('matches an opener with the same machine and handle', () => {
    expect(isRemoteParentOf({ handle: 'claude-3', machineId: 'm-0000000a' }, lead)).toBe(true);
  });

  it('refuses an opener from a different machine with the same handle', () => {
    expect(isRemoteParentOf({ handle: 'claude-3', machineId: 'm-0000000b' }, lead)).toBe(false);
  });

  it('refuses an opener with the same machine and a different handle', () => {
    expect(isRemoteParentOf({ handle: 'claude-4', machineId: 'm-0000000a' }, lead)).toBe(false);
  });

  it('refuses a local opener, and no opener at all', () => {
    expect(isRemoteParentOf({ handle: 'claude-3', sessionId: 'x' }, lead)).toBe(false);
    expect(isRemoteParentOf(undefined, lead)).toBe(false);
  });
});
