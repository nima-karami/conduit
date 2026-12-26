import { beforeEach, describe, expect, it } from 'vitest';
import { AgentRegistry } from '../agents/agent-registry';
import { folderKey } from '../files/folder-key';
import type { AgentDefinition, Session } from '../types';
import { COMMAND_AGENT_ID } from './session-command';
import { SessionManager } from './session-manager';

const claude: AgentDefinition = {
  id: 'claude',
  label: 'Claude',
  command: 'claude',
  args: [],
  icon: 'sparkle',
  color: 'terminal.ansiMagenta',
  cwdStrategy: 'workspaceFolder',
};

function seqIds() {
  let n = 0;
  return () => `id${n++}`;
}

/**
 * A manager backed by a mutable `clock` (set `h.clock` to advance time) with one
 * `/work/proj` session created at t=1000 and an onChange counter (`h.calls`).
 */
function managerWithClockAndSession() {
  const h = { clock: 1000, calls: 0 } as {
    clock: number;
    calls: number;
    m: SessionManager;
    s: Session;
  };
  h.m = new SessionManager(new AgentRegistry([claude]), seqIds(), () => h.clock);
  h.s = h.m.create('claude', '/work/proj');
  h.m.onChange(() => h.calls++);
  return h;
}

describe('SessionManager (model)', () => {
  let mgr: SessionManager;
  beforeEach(() => {
    mgr = new SessionManager(new AgentRegistry([claude]), seqIds());
  });

  it('creates a running session named after the folder basename only', () => {
    const s = mgr.create('claude', '/work/proj');
    expect(s.status).toBe('running');
    expect(s.agentId).toBe('claude');
    expect(s.home).toBe('/work/proj');
    expect(s.name).toBe('proj'); // folder basename only — no agent suffix
    expect(mgr.list()).toHaveLength(1);
  });

  it('preserves an explicit name (does not apply the default scheme)', () => {
    const s = mgr.create('claude', '/work/proj', { name: 'My Session' });
    expect(s.name).toBe('My Session');
  });

  it('keeps an MCP opener’s explicit label across terminal titles and restore', () => {
    const s = mgr.create('claude', '/work/proj', {
      name: 'Helper',
      lockTitle: true,
      openedBy: { handle: 'lead', sessionId: 'lead-id' },
    });
    mgr.applyTitle(s.id, 'CLI generated title');
    expect(mgr.get(s.id)?.name).toBe('Helper');
    mgr.rename(s.id, 'Renamed by user');
    mgr.applyTitle(s.id, 'Another CLI title');
    expect(mgr.get(s.id)?.name).toBe('Renamed by user');
    const restored = new SessionManager(new AgentRegistry([claude]), seqIds());
    restored.restore(mgr.list());
    restored.applyTitle(s.id, 'Title after restore');
    expect(restored.get(s.id)?.name).toBe('Renamed by user');
  });

  it('preserves the fallback label for an agent opened without a label', () => {
    const s = mgr.create('claude', '/work/proj', {
      openedBy: { handle: 'lead', sessionId: 'lead-id' },
    });
    mgr.applyTitle(s.id, 'CLI generated title');
    expect(mgr.get(s.id)?.name).toBe('proj');
  });

  it('stamps createdAt and lastActiveAt from injected now on create', () => {
    let clock = 1000;
    const m = new SessionManager(new AgentRegistry([claude]), seqIds(), () => clock);
    const s = m.create('claude', '/work/proj');
    expect(s.createdAt).toBe(1000);
    expect(s.lastActiveAt).toBe(1000);
    clock = 2000;
    expect(m.get(s.id)?.createdAt).toBe(1000); // unchanged
  });

  it('touch() bumps lastActiveAt only; unknown id is a no-op', () => {
    const h = managerWithClockAndSession();
    h.clock = 5000;
    h.m.touch(h.s.id);
    expect(h.m.get(h.s.id)?.lastActiveAt).toBe(5000);
    expect(h.m.get(h.s.id)?.createdAt).toBe(1000);
    expect(h.calls).toBe(1);
    h.m.touch('nope'); // unknown -> no emit, no throw
    expect(h.calls).toBe(1);
  });

  it('throttles touch() within minIntervalMs (coalesces keystroke bumps)', () => {
    const h = managerWithClockAndSession();
    h.clock = 1100; // 100ms later, inside the 30s window
    h.m.touch(h.s.id, 30_000);
    expect(h.m.get(h.s.id)?.lastActiveAt).toBe(1000); // skipped, not bumped
    expect(h.calls).toBe(0);
    h.clock = 40_000; // well past the window
    h.m.touch(h.s.id, 30_000);
    expect(h.m.get(h.s.id)?.lastActiveAt).toBe(40_000); // bumped
    expect(h.calls).toBe(1);
  });

  it('sorts available via lastActiveAt (model exposes the field)', () => {
    let clock = 1000;
    const m = new SessionManager(new AgentRegistry([claude]), seqIds(), () => clock);
    const a = m.create('claude', '/a');
    clock = 3000;
    const b = m.create('claude', '/b');
    const byActive = m.list().sort((x, y) => y.lastActiveAt - x.lastActiveAt);
    expect(byActive[0].id).toBe(b.id);
    expect(byActive[1].id).toBe(a.id);
  });

  it('throws when the agent is unknown', () => {
    expect(() => mgr.create('nope', '/work/proj')).toThrow(/unknown agent/i);
  });

  it('renames a session (ignoring blank names)', () => {
    const s = mgr.create('claude', '/work/proj');
    mgr.rename(s.id, 'My Session');
    expect(mgr.get(s.id)?.name).toBe('My Session');
    mgr.rename(s.id, '   ');
    expect(mgr.get(s.id)?.name).toBe('My Session');
  });

  it('removes a session', () => {
    const s = mgr.create('claude', '/work/proj');
    mgr.remove(s.id);
    expect(mgr.list()).toHaveLength(0);
  });

  it('updates status and notifies once per change', () => {
    let calls = 0;
    mgr.onChange(() => calls++);
    const s = mgr.create('claude', '/a');
    mgr.setStatus(s.id, 'exited');
    mgr.setStatus(s.id, 'exited'); // no-op, same status
    expect(mgr.get(s.id)?.status).toBe('exited');
    expect(calls).toBe(2); // create + first setStatus
  });

  it('restores persisted sessions as stale, backfilling lastActiveAt from createdAt', () => {
    // Legacy persisted session: has createdAt but no lastActiveAt field.
    mgr.restore([
      {
        id: 'x',
        name: 'Old',
        agentId: 'claude',
        home: '/a',
        status: 'running',
        createdAt: 42,
      } as Session,
    ]);
    expect(mgr.list()).toHaveLength(1);
    expect(mgr.get('x')?.status).toBe('stale');
    expect(mgr.get('x')?.lastActiveAt).toBe(42); // backfilled from createdAt
  });
});

describe('SessionManager folders and projects', () => {
  function counted() {
    const m = new SessionManager(new AgentRegistry([claude]), seqIds());
    const h = { m, calls: 0 };
    m.onChange(() => h.calls++);
    return h;
  }

  it('create stores roots, projectId and seeds missingRoots ∩ roots', () => {
    const { m } = counted();
    const s = m.create('claude', 'C:/w/home', {
      roots: ['C:/w/a', 'C:/w/b', 'C:/w/c'],
      missingRoots: ['c:/W/C', 'C:/w/zzz', 'C:/w/a'],
      projectId: 'p1',
    });
    expect(s.roots).toEqual(['C:/w/a', 'C:/w/b', 'C:/w/c']);
    expect(s.missingRoots).toEqual(['C:/w/a', 'C:/w/c']);
    expect(s.projectId).toBe('p1');
    const plain = m.create('claude', '/w/plain');
    expect(plain.roots).toEqual([]);
    expect('missingRoots' in plain).toBe(false);
    expect('projectId' in plain).toBe(false);
    expect(
      'missingRoots' in m.create('claude', '/w/x', { roots: ['/w/r'], missingRoots: [] }),
    ).toBe(false);
  });

  it('duplicate copies home, roots, missingRoots, projectId', () => {
    const { m } = counted();
    const src = m.create('claude', '/w/home', {
      roots: ['/w/a', '/w/b'],
      missingRoots: ['/w/b'],
      projectId: 'p1',
    });
    const dup = m.duplicate(src.id);
    expect(dup).toMatchObject({
      agentId: 'claude',
      home: '/w/home',
      roots: ['/w/a', '/w/b'],
      missingRoots: ['/w/b'],
      projectId: 'p1',
    });
    expect(dup?.roots).not.toBe(src.roots);
    expect(dup?.missingRoots).not.toBe(src.missingRoots);
  });

  it.each(['previous-space', null])(
    'duplicates the pending rule baseline %s before publishing',
    (rulesFrom) => {
      const { m } = counted();
      const src = m.create('claude', '/w/home', { projectId: 'destination' });
      m.setRulesFrom(src.id, rulesFrom);
      const observed: (string | null | undefined)[] = [];
      m.onChange(() => observed.push(m.list().at(-1)?.rulesFrom));
      expect(m.duplicate(src.id)?.rulesFrom).toBe(rulesFrom);
      expect(observed).toEqual([rulesFrom]);
    },
  );

  it('addRoot appends', () => {
    const h = counted();
    const s = h.m.create('claude', '/w/home', { roots: ['/w/a'] });
    h.calls = 0;
    expect(h.m.addRoot(s.id, '/w/b')).toBe(true);
    expect(h.m.get(s.id)?.roots).toEqual(['/w/a', '/w/b']);
    expect(h.calls).toBe(1);
    expect(h.m.addRoot('nope', '/w/c')).toBe(false);
    expect(h.calls).toBe(1);
  });

  it('removeRoot by key drops its missing flag', () => {
    const h = counted();
    const s = h.m.create('claude', 'C:/w/home', {
      roots: ['C:/w/A', 'C:/w/B'],
      missingRoots: ['C:/w/A', 'C:/w/B'],
    });
    h.calls = 0;
    expect(h.m.removeRoot(s.id, 'c:/w/a')).toBe(true);
    expect(h.m.get(s.id)?.roots).toEqual(['C:/w/B']);
    expect(h.m.get(s.id)?.missingRoots).toEqual(['C:/w/B']);
    expect(h.m.removeRoot(s.id, 'c:/w/b')).toBe(true);
    expect(h.m.get(s.id)?.roots).toEqual([]);
    expect(h.m.get(s.id) && 'missingRoots' in (h.m.get(s.id) ?? {})).toBe(false);
    expect(h.m.removeRoot(s.id, 'c:/w/b')).toBe(false);
    expect(h.calls).toBe(2);
  });

  it('replaceRoot keeps the index', () => {
    const h = counted();
    const s = h.m.create('claude', '/w/home', {
      roots: ['/w/a', '/w/b', '/w/c'],
      missingRoots: ['/w/b', '/w/c'],
    });
    expect(h.m.replaceRoot(s.id, '/w/b', '/w/B2')).toBe(true);
    expect(h.m.get(s.id)?.roots).toEqual(['/w/a', '/w/B2', '/w/c']);
    expect(h.m.get(s.id)?.missingRoots).toEqual(['/w/c']);
    expect(h.m.replaceRoot(s.id, '/w/zzz', '/w/q')).toBe(false);
  });

  it('setHome swap moves the missing flag to homeMissing and back', () => {
    const h = counted();
    const s = h.m.create('claude', '/w/home', { roots: ['/w/a', '/w/r'], missingRoots: ['/w/r'] });
    h.calls = 0;
    expect(h.m.setHome(s.id, '/w/r', true)).toBe(true);
    let cur = h.m.get(s.id);
    expect(cur?.home).toBe('/w/r');
    expect(cur?.homeMissing).toBe(true);
    expect(cur?.roots).toEqual(['/w/a', '/w/home']);
    expect(cur && 'missingRoots' in cur).toBe(false);

    expect(h.m.setHome(s.id, '/w/home', true)).toBe(true);
    cur = h.m.get(s.id);
    expect(cur?.home).toBe('/w/home');
    expect(cur && 'homeMissing' in cur).toBe(false);
    expect(cur?.roots).toEqual(['/w/a', '/w/r']);
    expect(cur?.missingRoots).toEqual(['/w/r']);
    expect(h.calls).toBe(2);
  });

  it('setHome keepOldHome:false does not append', () => {
    const h = counted();
    const s = h.m.create('claude', '/w/home', { roots: ['/w/a'] });
    expect(h.m.setHome(s.id, '/w/new', false)).toBe(true);
    expect(h.m.get(s.id)?.home).toBe('/w/new');
    expect(h.m.get(s.id)?.roots).toEqual(['/w/a']);
    expect(h.m.setHome(s.id, '/w/new', true)).toBe(false);
  });

  it('setProject sets/clears', () => {
    const h = counted();
    const s = h.m.create('claude', '/w/home');
    h.calls = 0;
    expect(h.m.setProject(s.id, 'p1')).toBe(true);
    expect(h.m.get(s.id)?.projectId).toBe('p1');
    expect(h.m.setProject(s.id, 'p1')).toBe(false);
    expect(h.m.setProject(s.id, undefined)).toBe(true);
    expect('projectId' in (h.m.get(s.id) ?? {})).toBe(false);
    expect(h.m.setProject('nope', 'p1')).toBe(false);
    expect(h.calls).toBe(2);
  });

  it('clearProject: every holder cleared, one emit', () => {
    const h = counted();
    const a = h.m.create('claude', '/w/a', { projectId: 'p1' });
    const b = h.m.create('claude', '/w/b', { projectId: 'p1' });
    const c = h.m.create('claude', '/w/c', { projectId: 'p2' });
    h.calls = 0;
    expect(h.m.clearProject('p1')).toBe(2);
    expect(h.calls).toBe(1);
    expect('projectId' in (h.m.get(a.id) ?? {})).toBe(false);
    expect('projectId' in (h.m.get(b.id) ?? {})).toBe(false);
    expect(h.m.get(c.id)?.projectId).toBe('p2');
    expect(h.m.clearProject('p1')).toBe(0);
    expect(h.calls).toBe(1);
  });

  it('setFolderHealth intersects with current roots (removeRoot mid-check keeps I3)', () => {
    const h = counted();
    const s = h.m.create('claude', 'C:/w/home', { roots: ['C:/w/a', 'C:/w/b', 'C:/w/c'] });
    h.m.removeRoot(s.id, 'c:/w/b');
    h.calls = 0;
    const health = { homeKey: 'c:/w/home', homeMissing: false };
    expect(
      h.m.setFolderHealth(s.id, { ...health, missingRoots: ['c:/W/C', 'C:/w/b', 'C:/w/gone'] }),
    ).toBe(true);
    expect(h.m.get(s.id)?.missingRoots).toEqual(['C:/w/c']);
    expect(h.m.setFolderHealth(s.id, { ...health, missingRoots: ['C:/w/c', 'C:/w/a'] })).toBe(true);
    expect(h.m.get(s.id)?.missingRoots).toEqual(['C:/w/a', 'C:/w/c']);
    expect(h.calls).toBe(2);
    expect(h.m.setFolderHealth('nope', { ...health, missingRoots: [] })).toBe(false);
  });

  it('setFolderHealth: stale homeKey after setHome → homeMissing ignored (S2)', () => {
    const h = counted();
    const s = h.m.create('claude', '/w/home', { roots: ['/w/r'] });
    const measured = folderKey('/w/home');
    h.m.setHome(s.id, '/w/new', true);
    h.calls = 0;
    expect(
      h.m.setFolderHealth(s.id, { homeKey: measured, missingRoots: [], homeMissing: true }),
    ).toBe(false);
    expect('homeMissing' in (h.m.get(s.id) ?? {})).toBe(false);
    expect(h.calls).toBe(0);
    expect(
      h.m.setFolderHealth(s.id, {
        homeKey: folderKey('/w/new'),
        missingRoots: [],
        homeMissing: true,
      }),
    ).toBe(true);
    expect(h.m.get(s.id)?.homeMissing).toBe(true);
  });

  it('setFolderHealth: fields absent when empty/false; no emit when unchanged', () => {
    const h = counted();
    const s = h.m.create('claude', '/w/home', { roots: ['/w/r'] });
    const homeKey = folderKey('/w/home');
    h.calls = 0;
    const set = (missingRoots: string[], homeMissing: boolean) =>
      h.m.setFolderHealth(s.id, { homeKey, missingRoots, homeMissing });
    expect(set([], false)).toBe(false);
    expect(set(['/w/r'], true)).toBe(true);
    expect(set(['/w/r'], true)).toBe(false);
    expect(h.calls).toBe(1);
    expect(set([], false)).toBe(true);
    const cur = h.m.get(s.id) ?? {};
    expect('missingRoots' in cur || 'homeMissing' in cur).toBe(false);
    expect(h.calls).toBe(2);
  });
});

describe('SessionManager conduit MCP fields', () => {
  it('setMcp emits change and patches only the MCP fields', () => {
    const h = managerWithClockAndSession();
    expect(h.m.setMcp(h.s.id, { mcpHandle: 'claude-1' })).toBe(true);
    expect(h.calls).toBe(1);
    expect(h.m.setMcp(h.s.id, { mcpNoticesPaused: true })).toBe(true);
    expect(h.calls).toBe(2);
    expect(h.m.get(h.s.id)).toMatchObject({ mcpHandle: 'claude-1', mcpNoticesPaused: true });
    expect(h.m.setMcp('nope', { mcpNoticesPaused: true })).toBe(false);
    expect(h.calls).toBe(2);
  });

  it('duplicate does not copy mcpHandle', () => {
    const h = managerWithClockAndSession();
    h.m.setMcp(h.s.id, { mcpHandle: 'claude-1', mcpNoticesPaused: true });
    const copy = h.m.duplicate(h.s.id);
    expect(copy?.mcpHandle).toBeUndefined();
    expect(copy?.mcpNoticesPaused).toBeUndefined();
  });
});

describe('SessionManager role brief', () => {
  const seq = (...ids: string[]) => {
    let i = 0;
    return () => ids[i++] ?? `x${i}`;
  };

  it('create takes a pre-minted id and brief state', () => {
    const m = new SessionManager(new AgentRegistry([claude]), seqIds());
    m.create('claude', '/w', { id: 'abc', brief: 'pending' });
    expect(m.get('abc')?.brief).toBe('pending');
  });

  it('create without a brief leaves the key absent', () => {
    const m = new SessionManager(new AgentRegistry([claude]), seqIds());
    expect('brief' in m.create('claude', '/w')).toBe(false);
  });

  it('create with a taken id throws and leaves the live session alone', () => {
    const m = new SessionManager(new AgentRegistry([claude]), seqIds());
    m.create('claude', '/w', { id: 'abc' });
    expect(() => m.create('claude', '/w', { id: 'abc' })).toThrow('Session id in use: abc');
    expect(m.list()).toHaveLength(1);
  });

  it('mintId skips a live id', () => {
    const m = new SessionManager(new AgentRegistry([claude]), seq('a', 'a', 'b'));
    m.create('claude', '/w');
    expect(m.mintId()).toBe('b');
  });

  it('duplicate keeps the model the session was opened with', () => {
    const m = new SessionManager(new AgentRegistry([claude]), seqIds());
    const src = m.create('claude', '/w', { model: 'opus' });
    expect(m.duplicate(src.id)?.model).toBe('opus');
  });

  it('duplicate forwards id and brief; without opts there is no brief', () => {
    const m = new SessionManager(new AgentRegistry([claude]), seqIds());
    const src = m.create('claude', '/w', { brief: 'sent' });
    expect(m.duplicate(src.id, { id: 'd', brief: 'pending' })?.brief).toBe('pending');
    expect(m.get('d')?.id).toBe('d');
    const plain = m.duplicate(src.id);
    expect(plain && 'brief' in plain).toBe(false);
  });

  it('setBrief emits only on a change; undefined deletes the key', () => {
    const h = managerWithClockAndSession();
    expect(h.m.setBrief(h.s.id, 'pending')).toBe(true);
    expect(h.calls).toBe(1);
    h.m.setBrief(h.s.id, 'pending');
    expect(h.calls).toBe(1);
    h.m.setBrief(h.s.id, 'sent');
    expect(h.calls).toBe(2);
    h.m.setBrief(h.s.id, undefined);
    expect(h.calls).toBe(3);
    expect('brief' in (h.m.get(h.s.id) ?? {})).toBe(false);
    h.m.setBrief(h.s.id, undefined);
    expect(h.calls).toBe(3);
  });

  it('setBrief on an unknown session is false', () => {
    const h = managerWithClockAndSession();
    expect(h.m.setBrief('nope', 'sent')).toBe(false);
    expect(h.calls).toBe(0);
  });
});

describe('SessionManager MCP control fields (control-tools spec §3.1, §3.3)', () => {
  const cmd = { command: 'node', args: ['-e', 'x'] };
  const opener = { handle: 'claude-1', sessionId: 'caller' };
  let m: SessionManager;
  beforeEach(() => {
    m = new SessionManager(new AgentRegistry([claude]), seqIds());
  });

  it('create command without opts.command throws Unknown agent: conduit:command', () => {
    expect(() => m.create(COMMAND_AGENT_ID, '/w')).toThrow(`Unknown agent: ${COMMAND_AGENT_ID}`);
  });

  it('create with command on another agent throws', () => {
    expect(() => m.create('claude', '/w', { command: cmd })).toThrow(
      `command requires agent ${COMMAND_AGENT_ID}`,
    );
    expect(m.list()).toEqual([]);
  });

  it('create command session stamps command and openedBy, no tool policy', () => {
    const s = m.create(COMMAND_AGENT_ID, '/w', { command: cmd, openedBy: opener });
    expect(s.agentId).toBe(COMMAND_AGENT_ID);
    expect(s.command).toEqual(cmd);
    expect(s.command).not.toBe(cmd);
    expect(s.openedBy).toEqual(opener);
    expect('mcpToolPolicy' in s).toBe(false);
  });

  it('create without command/openedBy adds neither key', () => {
    const s = m.create('claude', '/w');
    expect('command' in s).toBe(false);
    expect('openedBy' in s).toBe(false);
  });

  it('duplicate carries command, not tool policy or openedBy', () => {
    const s = m.create(COMMAND_AGENT_ID, '/w', { command: cmd, openedBy: opener });
    s.mcpToolPolicy = { open_file: { access: 'on' } };
    const d = m.duplicate(s.id);
    expect(d?.agentId).toBe(COMMAND_AGENT_ID);
    expect(d?.command).toEqual(cmd);
    expect(d && 'mcpToolPolicy' in d).toBe(false);
    expect(d && 'openedBy' in d).toBe(false);
  });
});

describe('SessionManager mcpToolPolicy (tool-policy spec §3.1)', () => {
  let m: SessionManager;
  beforeEach(() => {
    m = new SessionManager(new AgentRegistry([claude]), seqIds());
  });

  it('create and duplicate never carry mcpToolPolicy', () => {
    const s = m.create('claude', '/w');
    expect('mcpToolPolicy' in s).toBe(false);
    s.mcpToolPolicy = { open_file: { access: 'off' } };
    const d = m.duplicate(s.id);
    expect(d && 'mcpToolPolicy' in d).toBe(false);
  });
});

describe('SessionManager.setAutoResume', () => {
  it('sets an override, emits once per change, and inherit removes it', () => {
    const m = new SessionManager(new AgentRegistry([claude]), seqIds());
    const s = m.create('claude', '/work/proj');
    let emits = 0;
    m.onChange(() => emits++);
    expect(m.setAutoResume(s.id, 'off')).toBe(true);
    expect(m.get(s.id)?.autoResume).toBe('off');
    expect(m.setAutoResume(s.id, 'off')).toBe(true);
    expect(emits).toBe(1);
    expect(m.setAutoResume(s.id, 'inherit')).toBe(true);
    expect(m.get(s.id) && 'autoResume' in (m.get(s.id) ?? {})).toBe(false);
    expect(emits).toBe(2);
    expect(m.setAutoResume('nope', 'on')).toBe(false);
  });
});

it('moves a batch atomically, preserves opener identity and rejects a descendant destination', () => {
  const { m, s: lead } = managerWithClockAndSession();
  const openedBy = { handle: 'lead', sessionId: lead.id };
  const child = m.create('claude', '/work/child', { openedBy });
  const peer = m.create('claude', '/work/peer');
  expect(m.reparent([lead.id, peer.id], child.id)).toEqual({ ok: false, reason: 'cycle' });
  expect(peer.treeParentId).toBeUndefined();
  expect(m.reparent([child.id, lead.id], peer.id)).toEqual({ ok: true });
  expect(child.treeParentId).toBe(peer.id);
  expect(lead.treeParentId).toBe(peer.id);
  expect(child.openedBy).toEqual(openedBy);
  expect(m.reparent([child.id], null)).toEqual({ ok: true });
  expect(child.treeParentId).toBeNull();
});

it('rejects the entire batch when a source is unknown', () => {
  const { m, s } = managerWithClockAndSession();
  const parent = m.create('claude', '/work/parent');
  expect(m.reparent([s.id, 'missing'], parent.id)).toEqual({
    ok: false,
    reason: 'missing_session',
  });
  expect(s.treeParentId).toBeUndefined();
});

it('rejects a descendant through an intermediary outside the current view', () => {
  const { m, s } = managerWithClockAndSession();
  const hidden = m.create('claude', '/work/hidden', {
    openedBy: { sessionId: s.id, handle: 'parent' },
  });
  const target = m.create('claude', '/work/target', {
    openedBy: { sessionId: hidden.id, handle: 'hidden' },
  });
  expect(m.reparent([s.id], target.id)).toEqual({ ok: false, reason: 'cycle' });
  expect(s.treeParentId).toBeUndefined();
});
