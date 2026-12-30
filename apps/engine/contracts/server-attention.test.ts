import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  ReportedStatus,
  RuntimeEvent,
} from '../../../packages/workspace/contracts/terminal-runtime';
import { ServerAttention } from '../attention';
import type { AttentionEdge } from './server-ports';

let attention: ServerAttention;
let now = 0;
let emit: (e: RuntimeEvent) => void;
const edges: AttentionEdge[] = [];

function setup() {
  now = 0;
  edges.length = 0;
  const listeners = new Set<(e: RuntimeEvent) => void>();
  emit = (e) => {
    for (const l of listeners) l(e);
  };
  attention = new ServerAttention({
    runtime: {
      on: (l) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
    },
    now: () => now,
    sweepMs: 1_000_000,
  });
  attention.onEdge((e) => edges.push(e));
  emit({ type: 'spawned', sessionId: 'a', generation: 1, size: { cols: 80, rows: 24 } });
}
afterEach(() => attention?.dispose());

const data = (d: string) => emit({ type: 'data', sessionId: 'a', generation: 1, data: d });
const status = (s: ReportedStatus) => emit({ type: 'status', sessionId: 'a', status: s });
const at = (ms: number) => {
  now = ms;
};

describe('ServerAttention', () => {
  it('picks the root text and falls back to the most urgent child in id order', () => {
    setup();
    emit({ type: 'title', sessionId: 'a', title: 'Repeated title' });
    const records = [
      { id: 'z', state: 'working' as const, title: 'Work' },
      { id: 'y', state: 'error' as const, title: 'Later error' },
      { id: 'a', state: 'error' as const, msg: 'First error' },
    ];
    status({ state: 'working', title: 'Repeated title', msg: 'Root', records });
    expect(attention.statusOf('a').statusText).toEqual({ text: 'Root' });
    at(250);
    status({ state: 'working', title: 'Repeated title', records });
    expect(attention.statusOf('a').statusText).toEqual({ text: 'First error', more: 2 });
  });

  it('coalesces text updates and publishes a state change immediately', () => {
    vi.useFakeTimers();
    try {
      setup();
      status({ state: 'working', msg: 'Initial' });
      const changed = vi.fn();
      attention.onChange(changed);
      status({ state: 'working', msg: 'Skipped' });
      status({ state: 'working', msg: 'Newest' });
      vi.advanceTimersByTime(249);
      expect(changed).not.toHaveBeenCalled();
      at(250);
      vi.advanceTimersByTime(1);
      expect(changed).toHaveBeenCalledTimes(1);
      expect(attention.statusOf('a').statusText).toEqual({ text: 'Newest' });
      status({ state: 'working', msg: 'Superseded' });
      status({ state: 'done', msg: 'Finished' });
      expect(attention.statusOf('a')).toMatchObject({
        busy: false,
        completions: 1,
        finishedMessage: { text: 'Finished' },
      });
      expect(changed).toHaveBeenCalledTimes(2);
      expect(edges).toHaveLength(1);
      vi.advanceTimersByTime(250);
      expect(changed).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a finished report through exit and relaunch until a newer completion replaces it', () => {
    setup();
    status({ state: 'working' });
    status({ state: 'done', msg: 'Old' });
    at(250);
    status({ state: 'done', msg: 'Updated' });
    expect(attention.statusOf('a').completions).toBe(1);
    expect(attention.statusOf('a').finishedMessage).toEqual({ text: 'Updated' });
    emit({ type: 'exit', sessionId: 'a', generation: 1, code: 0, reason: 'exited' });
    emit({ type: 'spawned', sessionId: 'a', generation: 2, size: { cols: 80, rows: 24 } });
    expect(attention.statusOf('a').finishedMessage).toEqual({ text: 'Updated' });
    at(10_000);
    emit({ type: 'data', sessionId: 'a', generation: 2, data: 'x'.repeat(4000) });
    at(20_000);
    attention.sweep();
    expect(attention.statusOf('a').completions).toBe(2);
    expect(attention.statusOf('a').finishedMessage).toBeUndefined();
    attention.forgetSession('a');
    expect(attention.statusOf('a').completions).toBe(0);
  });

  it.each(['working', 'unreported'] as const)(
    'raises and clears Needs you for a blocked child under a %s root',
    (state) => {
      setup();
      const records = [
        {
          id: 'child',
          state: 'blocked' as const,
          kind: 'permission' as const,
          title: 'Child task',
          msg: 'Approve Bash',
        },
      ];
      status(state === 'working' ? { state, msg: 'Parent work', records } : { state, records });
      expect(attention.statusOf('a')).toMatchObject({
        busy: state === 'working',
        attentionReason: 'blocked',
        completions: 0,
        blockedStatusText: { text: 'Child task · Approve Bash' },
      });
      expect(attention.needsYouFacts()[0]).toMatchObject({
        blocked: 'permission',
        statusText: 'Child task · Approve Bash',
      });
      status({ state: 'working' });
      expect(attention.statusOf('a')).toMatchObject({ attentionReason: null, completions: 0 });
      expect(attention.needsYouFacts()[0].blocked).toBe(false);
    },
  );

  it('counts the root completion while a child remains blocked', () => {
    setup();
    const records = [{ id: 'child', state: 'blocked' as const, kind: null, title: 'Child waits' }];
    status({ state: 'working', records });
    status({ state: 'done', msg: 'Parent finished', records });
    expect(attention.statusOf('a')).toMatchObject({
      attentionReason: 'blocked',
      completedRun: true,
      completions: 1,
      finishedMessage: { text: 'Parent finished' },
    });
  });

  it('heuristics for a non-reporting program: a bell arms an edge on sweep', async () => {
    setup();
    at(10_000);
    data('done\x07');
    at(20_000);
    attention.sweep();
    expect(edges).toEqual([{ sessionId: 'a', kind: 'bell' }]);
    expect(attention.statusOf('a').needsAttention).toBe(true);
  });

  it('inert output is not activity', () => {
    setup();
    at(10_000);
    data('\x1b[?2004h');
    expect(attention.statusOf('a').busy).toBe(false);
    expect(attention.lastOutputAt('a')).toBe(0);
  });

  it('OSC 7501 is primary: working is busy, leaving it arms one run-end edge', () => {
    setup();
    at(10_000);
    status({ state: 'working' });
    expect(attention.statusOf('a')).toMatchObject({ busy: true, needsAttention: false });
    status({ state: 'idle' });
    expect(attention.statusOf('a')).toEqual({
      busy: false,
      needsAttention: true,
      completedRun: true,
      attentionReason: null,
      completions: 1,
      episode: expect.any(Number),
    });
    status({ state: 'idle' });
    expect(edges).toEqual([{ sessionId: 'a', kind: 'run-end' }]);
  });

  it('a reporting program ignores the output heuristics (bells, run-end)', () => {
    setup();
    status({ state: 'idle' });
    at(10_000);
    data('x'.repeat(4000));
    data('\x07');
    at(30_000);
    attention.sweep();
    expect(edges).toEqual([]);
    expect(attention.statusOf('a').needsAttention).toBe(false);
  });

  it('a blocked report arms once; a repeat is the same episode', () => {
    setup();
    status({ state: 'blocked', kind: 'permission' });
    status({ state: 'blocked', kind: 'permission' });
    attention.setVisible(1, ['a']);
    attention.dropWindow(1);
    status({ state: 'blocked', kind: 'permission' });
    expect(edges).toHaveLength(1);
    expect(attention.statusOf('a').needsAttention).toBe(false);
  });

  it('visibility acknowledges and suppresses, for both paths', () => {
    setup();
    status({ state: 'working' });
    attention.setVisible(1, ['a']);
    status({ state: 'done' });
    expect(edges).toEqual([]);
    attention.dropWindow(1);
    status({ state: 'working' });
    status({ state: 'done' });
    expect(attention.statusOf('a').needsAttention).toBe(true);
    expect(attention.setVisible(2, ['a'])).toBe(true);
    expect(attention.statusOf('a').needsAttention).toBe(false);
  });

  it('input into a hidden session is not an acknowledgment: the episode stays armed, once', () => {
    setup();
    at(10_000);
    data('\x07');
    at(20_000);
    attention.sweep();
    expect(attention.statusOf('a').needsAttention).toBe(true);
    attention.recordInput('a', 20_001);
    data('echo x\r\n');
    at(30_000);
    attention.sweep();
    expect(attention.statusOf('a').needsAttention).toBe(true);
    expect(edges).toHaveLength(1);
  });

  it('input does not clear a reported waiting episode', () => {
    setup();
    status({ state: 'working' });
    status({ state: 'done' });
    expect(attention.statusOf('a').needsAttention).toBe(true);
    attention.recordInput('a', 1);
    expect(attention.statusOf('a').needsAttention).toBe(true);
  });

  it('clearAll drops every window: an unwatched run arms again', () => {
    setup();
    attention.setVisible(1, ['a']);
    attention.clearAll();
    status({ state: 'working' });
    status({ state: 'idle' });
    expect(edges).toHaveLength(1);
  });

  it('an exit ends the episode; a status of null falls back to heuristics', () => {
    setup();
    status({ state: 'blocked', kind: null });
    status(null);
    expect(attention.statusOf('a').needsAttention).toBe(false);
    status({ state: 'blocked', kind: null });
    emit({ type: 'exit', sessionId: 'a', generation: 1, code: 0, reason: 'exited' });
    expect(attention.statusOf('a')).toMatchObject({ busy: false, needsAttention: false });
  });

  it('paints are never activity', () => {
    setup();
    at(10_000);
    emit({
      type: 'paint',
      sessionId: 'a',
      generation: 1,
      data: 'x'.repeat(5000),
      size: { cols: 80, rows: 24 },
      cause: 'gap',
    });
    expect(attention.statusOf('a').busy).toBe(false);
  });
});

describe('ServerAttention — completions and reasons (sidebar-agent-tree spec §4)', () => {
  const big = () => data('x'.repeat(2000));
  const facts = () => {
    const s = attention.statusOf('a');
    return { attentionReason: s.attentionReason, completions: s.completions };
  };

  it('counts the fake MCP agent busy run after its startup prompt has settled', () => {
    setup();
    at(100);
    data('fake❯');
    at(1600);
    attention.sweep();
    expect(attention.statusOf('a').busy).toBe(false);
    for (let n = 1; n <= 30; n++) {
      at(1700 + n * 100);
      data(`working ${n}\r\n`);
      attention.sweep();
    }
    data('fake❯');
    at(8700);
    attention.sweep();
    expect(facts().completions).toBe(1);
    expect(edges).toEqual([]);
    at(30_000);
    attention.sweep();
    expect(facts().completions).toBe(1);
  });

  it('does not count small mid-turn dribbles separated by busy-window pauses', () => {
    setup();
    for (let n = 0; n < 10; n++) {
      at(10_000 + n * 2000);
      data(`working ${n}\r\n`);
      attention.sweep();
    }
    at(40_000);
    attention.sweep();
    expect(facts().completions).toBe(0);
  });

  it('an untracked session reads neutral facts', () => {
    setup();
    attention.found();
    expect(attention.statusOf('nobody')).toEqual({
      busy: false,
      needsAttention: false,
      completedRun: false,
      attentionReason: null,
      completions: 0,
    });
  });

  it('a heuristic run counts while visible, with no legacy edge', () => {
    setup();
    attention.setVisible(1, ['a']);
    at(10_000);
    big();
    at(20_000);
    attention.sweep();
    expect(facts()).toEqual({ attentionReason: null, completions: 1 });
    expect(edges).toEqual([]);
    expect(attention.statusOf('a').needsAttention).toBe(false);
  });

  it('every qualifying heuristic run counts, even with the legacy episode armed', () => {
    setup();
    at(10_000);
    big();
    at(20_000);
    attention.sweep();
    at(30_000);
    big();
    at(40_000);
    attention.sweep();
    expect(facts().completions).toBe(2);
    expect(edges).toEqual([{ sessionId: 'a', kind: 'run-end' }]);
  });

  it('a reported Working -> Done/Idle counts once; Blocked and repeats do not', () => {
    setup();
    status({ state: 'working' });
    status({ state: 'done' });
    status({ state: 'done' });
    expect(facts().completions).toBe(1);
    status({ state: 'working' });
    status({ state: 'blocked', kind: 'permission' });
    expect(facts().completions).toBe(1);
    status({ state: 'working' });
    status({ state: 'idle' });
    expect(facts().completions).toBe(2);
    status({ state: 'working' });
    status({ state: 'error' });
    expect(facts().completions).toBe(2);
  });

  it('a reporting program’s output is not also counted by the heuristic', () => {
    setup();
    status({ state: 'working' });
    at(10_000);
    big();
    status({ state: 'done' });
    at(30_000);
    attention.sweep();
    expect(facts().completions).toBe(1);
  });

  it('the counter survives spawn and exit, and resets on forget and a new server', () => {
    setup();
    status({ state: 'working' });
    status({ state: 'done' });
    emit({ type: 'exit', sessionId: 'a', generation: 1, code: 0, reason: 'exited' });
    emit({ type: 'spawned', sessionId: 'a', generation: 2, size: { cols: 80, rows: 24 } });
    expect(facts().completions).toBe(1);
    attention.forgetSession('a');
    expect(facts().completions).toBe(0);
    status({ state: 'working' });
    status({ state: 'done' });
    expect(facts().completions).toBe(1);
    attention.dispose();
    setup();
    expect(facts().completions).toBe(0);
  });

  it('entering Blocked while hidden is the blocked reason; Working, visibility and exit clear it', () => {
    setup();
    status({ state: 'blocked', kind: 'question' });
    expect(facts().attentionReason).toBe('blocked');
    status({ state: 'working' });
    expect(facts().attentionReason).toBeNull();
    status({ state: 'blocked', kind: 'question' });
    attention.setVisible(1, ['a']);
    expect(facts().attentionReason).toBeNull();
    attention.dropWindow(1);
    status({ state: 'working' });
    status({ state: 'blocked', kind: null });
    expect(facts().attentionReason).toBe('blocked');
    emit({ type: 'exit', sessionId: 'a', generation: 1, code: 0, reason: 'exited' });
    expect(facts().attentionReason).toBeNull();
  });

  it('leaving Blocked for Done clears the reason and is not a completion', () => {
    setup();
    status({ state: 'blocked', kind: 'permission' });
    status({ state: 'done' });
    expect(facts()).toEqual({ attentionReason: null, completions: 0 });
  });

  it('Blocked on a visible session is no reason, as the legacy episode', () => {
    setup();
    attention.setVisible(1, ['a']);
    status({ state: 'blocked', kind: 'permission' });
    expect(facts().attentionReason).toBeNull();
  });

  it('a genuine bell while hidden is the bell reason and no completion; seeing it clears it', () => {
    setup();
    at(10_000);
    data('\x07');
    at(11_000);
    attention.sweep();
    expect(facts()).toEqual({ attentionReason: 'bell', completions: 0 });
    attention.setVisible(1, ['a']);
    expect(facts().attentionReason).toBeNull();
  });

  it('a bell on a visible session is no reason', () => {
    setup();
    attention.setVisible(1, ['a']);
    at(10_000);
    data('\x07');
    at(11_000);
    attention.sweep();
    expect(facts().attentionReason).toBeNull();
  });

  it('a counter-only or reason-only change notifies onChange and raises no edge', () => {
    setup();
    let changes = 0;
    attention.onChange(() => changes++);
    attention.setVisible(1, ['a']);
    at(10_000);
    big();
    at(12_000);
    attention.sweep(); // busy -> idle
    changes = 0;
    at(20_000);
    attention.sweep();
    expect(facts().completions).toBe(1);
    expect(changes).toBe(1);
    attention.dropWindow(1);
    status({ state: 'blocked', kind: 'permission' });
    changes = 0;
    status({ state: 'working' });
    status({ state: 'done' });
    expect(changes).toBeGreaterThanOrEqual(2);
    expect(edges.map((e) => e.kind)).toEqual(['run-end', 'run-end']);
  });
});

describe('ServerAttention — review round (authority switch, bell latch)', () => {
  const facts = () => {
    const s = attention.statusOf('a');
    return { attentionReason: s.attentionReason, completions: s.completions };
  };

  it('a program that stops reporting right after a reported Done counts that run once', () => {
    setup();
    status({ state: 'working' });
    at(10_000);
    data('x'.repeat(2000));
    status({ state: 'done' });
    status(null);
    at(30_000);
    attention.sweep();
    expect(facts().completions).toBe(1);
  });

  it('heuristic evidence from before a program starts reporting never completes later', () => {
    setup();
    at(10_000);
    data('x'.repeat(2000));
    status({ state: 'idle' });
    status(null);
    at(30_000);
    attention.sweep();
    expect(facts().completions).toBe(0);
  });

  it('every unseen bell raises the reason, even with the legacy episode already armed', () => {
    setup();
    at(10_000);
    data('x'.repeat(2000));
    at(20_000);
    attention.sweep();
    expect(attention.statusOf('a').needsAttention).toBe(true);
    expect(facts().attentionReason).toBeNull();
    at(25_000);
    data('\x07');
    expect(facts().attentionReason).toBe('bell');
  });

  it('the bell reason survives output inside the same run and clears when Working resumes', () => {
    setup();
    at(10_000);
    data('ask?\x07');
    at(10_500);
    data('statusline');
    expect(facts().attentionReason).toBe('bell');
    at(13_000);
    attention.sweep(); // quiet: no longer busy
    data('working again');
    expect(facts().attentionReason).toBeNull();
  });

  it('seeing the session clears the bell reason', () => {
    setup();
    at(10_000);
    data('\x07');
    expect(facts().attentionReason).toBe('bell');
    attention.setVisible(1, ['a']);
    expect(facts().attentionReason).toBeNull();
  });
});

describe('ServerAttention — resume issue (CON-11)', () => {
  const fact = () => {
    const s = attention.statusOf('a');
    return { attentionReason: s.attentionReason, stuckReason: s.stuckReason };
  };
  const USAGE = { kind: 'usage-limit' as const, reason: 'Codex usage limit reached' };

  it('is needs-you with its reason, and outranks a stuck screen', () => {
    setup();
    attention.setStuck('a', USAGE);
    attention.setResumeIssue('a', 'Auto-resume: still limited');
    expect(fact()).toEqual({ attentionReason: 'stuck', stuckReason: 'Auto-resume: still limited' });
  });

  it('survives the host clearing the stuck screen and a PTY exit', () => {
    setup();
    attention.setResumeIssue('a', 'limit reached, reset time unknown');
    attention.setStuck('a', null);
    emit({ type: 'exit', sessionId: 'a', generation: 1, code: 0, reason: 'exited' });
    expect(fact().stuckReason).toBe('limit reached, reset time unknown');
  });

  it('clears on null and on forgetSession, and changes fire once per change', () => {
    setup();
    let changes = 0;
    attention.onChange(() => changes++);
    attention.setResumeIssue('a', 'no response');
    attention.setResumeIssue('a', 'no response');
    attention.setResumeIssue('a', null);
    attention.setResumeIssue('a', null);
    expect(changes).toBe(2);
    expect(fact()).toEqual({ attentionReason: null, stuckReason: undefined });
    attention.setResumeIssue('a', 'no response');
    attention.forgetSession('a');
    expect(fact().stuckReason).toBeUndefined();
  });
});

describe('ServerAttention — needs-you facts (CON-21 C11)', () => {
  it('needsYouFacts reports a hidden permission block', () => {
    setup();
    at(10_000);
    status({ state: 'blocked', kind: 'permission' });
    expect(attention.needsYouFacts()).toEqual([
      { sessionId: 'a', blocked: 'permission', visible: false, resumeIssue: null },
    ]);
  });

  it('needsYouFacts reports false once the block clears', () => {
    setup();
    status({ state: 'blocked', kind: 'question' });
    status({ state: 'working' });
    expect(attention.needsYouFacts()).toEqual([
      { sessionId: 'a', blocked: false, visible: false, resumeIssue: null },
    ]);
  });

  it('needsYouFacts reports visible true for a shown session', () => {
    setup();
    status({ state: 'blocked', kind: 'auth' });
    attention.setVisible(1, ['a']);
    expect(attention.needsYouFacts()).toEqual([
      { sessionId: 'a', blocked: 'auth', visible: true, resumeIssue: null },
    ]);
  });

  it('needsYouFacts carries the resume issue and drops it when cleared', () => {
    setup();
    attention.setResumeIssue('a', 'no response');
    expect(attention.needsYouFacts()).toEqual([
      { sessionId: 'a', blocked: false, visible: false, resumeIssue: 'no response' },
    ]);
    attention.setResumeIssue('a', null);
    expect(attention.needsYouFacts()).toEqual([]);
  });

  it('entering blocked while visible still fires onChange', () => {
    setup();
    attention.setVisible(1, ['a']);
    let changes = 0;
    attention.onChange(() => changes++);
    status({ state: 'blocked', kind: 'permission' });
    expect(changes).toBe(1);
  });

  it('a block changing kind fires onChange; a repeated kind does not', () => {
    setup();
    status({ state: 'blocked', kind: 'permission' });
    let changes = 0;
    attention.onChange(() => changes++);
    status({ state: 'blocked', kind: 'question' });
    status({ state: 'blocked', kind: 'question' });
    expect(changes).toBe(1);
  });

  it('a visibility change alone fires onChange, including a window closing', () => {
    setup();
    status({ state: 'blocked', kind: 'permission' });
    let changes = 0;
    attention.onChange(() => changes++);
    attention.setVisible(1, ['a']);
    expect(changes).toBe(1);
    attention.dropWindow(1);
    expect(changes).toBe(2);
    expect(attention.needsYouFacts()[0]?.visible).toBe(false);
  });

  it('forgetting a session with a fact fires onChange and removes it', () => {
    setup();
    attention.setResumeIssue('a', 'no response');
    let changes = 0;
    attention.onChange(() => changes++);
    attention.forgetSession('a');
    expect(changes).toBe(1);
    expect(attention.needsYouFacts()).toEqual([]);
  });
});

describe('ServerAttention — stuck screens (CON-151)', () => {
  const stuckFact = () => {
    const s = attention.statusOf('a');
    return { attentionReason: s.attentionReason, stuckReason: s.stuckReason };
  };
  const USAGE = { kind: 'usage-limit' as const, reason: 'Codex usage limit reached' };

  it('a stuck screen is needs-you with the reason text', () => {
    setup();
    attention.setStuck('a', USAGE);
    expect(stuckFact()).toEqual({ attentionReason: 'stuck', stuckReason: USAGE.reason });
  });

  it('stuck outranks a reported Working status', () => {
    setup();
    status({ state: 'working' });
    attention.setStuck('a', USAGE);
    expect(stuckFact().attentionReason).toBe('stuck');
    expect(attention.statusOf('a').busy).toBe(true);
  });

  it('clearing returns to what the program reports', () => {
    setup();
    status({ state: 'blocked', kind: 'question' });
    attention.setStuck('a', USAGE);
    attention.setStuck('a', null);
    expect(stuckFact()).toEqual({ attentionReason: 'blocked', stuckReason: undefined });
  });

  it('visibility does not clear a stuck screen the host has not seen recover', () => {
    setup();
    attention.setStuck('a', USAGE);
    attention.setVisible(1, ['a']);
    expect(stuckFact().attentionReason).toBe('stuck');
  });

  it('exit clears a stuck screen', () => {
    setup();
    attention.setStuck('a', USAGE);
    emit({ type: 'exit', sessionId: 'a', generation: 1, code: 0, reason: 'exited' });
    expect(stuckFact()).toEqual({ attentionReason: null, stuckReason: undefined });
  });

  it('onChange fires once per change, not for a repeated value', () => {
    setup();
    let changes = 0;
    attention.onChange(() => changes++);
    attention.setStuck('a', USAGE);
    attention.setStuck('a', { ...USAGE });
    expect(changes).toBe(1);
    attention.setStuck('a', { kind: 'update-prompt', reason: 'Codex is asking whether to update' });
    expect(changes).toBe(2);
    attention.setStuck('a', null);
    attention.setStuck('a', null);
    expect(changes).toBe(3);
  });
});

describe('ServerAttention: the number of a finish and of a ring', () => {
  const seen = (episode: number | undefined) => attention.seen('a', episode ?? 0);
  const finish = () => {
    status({ state: 'working' });
    status({ state: 'done' });
  };
  const ring = () => data('\x07');

  it('numbers each finish, and marks it seen only for its current number', () => {
    setup();
    expect(attention.statusOf('a').episode).toBeUndefined();
    finish();
    const first = attention.statusOf('a').episode;
    finish();
    const second = attention.statusOf('a').episode;
    expect(second).toBeGreaterThan(first ?? 0);
    seen(first);
    expect(attention.statusOf('a').seenCompletions).toBeUndefined();
    seen(second);
    expect(attention.statusOf('a')).toMatchObject({ completions: 2, seenCompletions: 2 });
  });

  it('numbers each ring, and tells that a bell that rang again has a new one', () => {
    setup();
    ring();
    const first = attention.statusOf('a').episode;
    const changed = vi.fn();
    attention.onChange(changed);
    now += 1000;
    ring();
    expect(attention.statusOf('a').episode).toBeGreaterThan(first ?? 0);
    expect(changed).toHaveBeenCalled();
    seen(first);
    expect(attention.statusOf('a').attentionReason).toBe('bell');
    seen(attention.statusOf('a').episode);
    expect(attention.statusOf('a').attentionReason).toBeNull();
  });

  it('never clears blocked or stuck', () => {
    setup();
    finish();
    status({ state: 'blocked', kind: 'permission' });
    seen(attention.statusOf('a').episode);
    expect(attention.statusOf('a').attentionReason).toBe('blocked');
    attention.setStuck('a', { kind: 'usage-limit', reason: 'Usage limit' });
    seen(attention.statusOf('a').episode);
    expect(attention.statusOf('a').attentionReason).toBe('stuck');
  });

  it('skips an unknown agent and forgets with its session', () => {
    setup();
    attention.seen('nobody', 1);
    finish();
    seen(attention.statusOf('a').episode);
    attention.forgetSession('a');
    expect(attention.statusOf('a').episode).toBeUndefined();
    expect(attention.statusOf('a').seenCompletions).toBeUndefined();
  });
});

describe('ServerAttention: episode numbers', () => {
  it('start from the time the engine started, so a mark held over a restart names nothing', () => {
    now = 5_000_000;
    const listeners = new Set<(e: RuntimeEvent) => void>();
    const later = new ServerAttention({
      runtime: {
        on: (l) => {
          listeners.add(l);
          return () => listeners.delete(l);
        },
      },
      now: () => now,
      sweepMs: 1_000_000,
    });
    for (const l of listeners) {
      l({ type: 'spawned', sessionId: 'a', generation: 1, size: { cols: 80, rows: 24 } });
      l({ type: 'status', sessionId: 'a', status: { state: 'working' } });
      l({ type: 'status', sessionId: 'a', status: { state: 'idle' } });
    }
    expect(later.statusOf('a').episode).toBe(5_000_001);
    later.dispose();
  });
});

describe('ServerAttention — a program that never stops ringing', () => {
  it('tells of it once a second at most', () => {
    setup();
    const changed = vi.fn();
    attention.onChange(changed);
    for (let ms = 0; ms < 10_000; ms += 5) {
      at(100_000 + ms);
      data('\x07');
    }
    expect(changed.mock.calls.length).toBeLessThanOrEqual(12);
    const episode = attention.statusOf('a').episode as number;
    at(120_000);
    data('\x07');
    expect(attention.statusOf('a').episode).toBe(episode + 1);
  });
});

describe('after a start of the server, for a terminal that was running before', () => {
  const found = (sessionId = 'a') =>
    emit({
      type: 'spawned',
      sessionId,
      generation: 1,
      size: { cols: 80, rows: 24 },
      resumed: true,
    });
  const unknown = (id = 'a') => attention.statusOf(id).activityUnknown === true;

  it('says that it does not know yet, until all terminals are found', () => {
    setup();
    expect(unknown('b')).toBe(true);
    found('b');
    attention.found();
    expect(unknown('b')).toBe(true);
    expect(unknown('ended meanwhile')).toBe(false);
  });

  it('knows a program that it started itself', () => {
    setup();
    expect(unknown()).toBe(false);
  });

  it.each<[string, () => void, boolean]>([
    ['prints', () => data('hello'), true],
    ['reports that it works', () => status({ state: 'working' }), true],
    ['reports that it waits', () => status({ state: 'idle' }), false],
    [
      'exits',
      () => emit({ type: 'exit', sessionId: 'a', generation: 1, code: 0, reason: 'exited' }),
      false,
    ],
  ])('knows it as soon as the program %s, and says so', (_, act, busy) => {
    setup();
    found();
    attention.found();
    const changed = vi.fn();
    attention.onChange(changed);
    act();
    expect(attention.statusOf('a').busy).toBe(busy);
    expect(unknown()).toBe(false);
    expect(changed).toHaveBeenCalled();
  });

  it('still does not know it after a report of nothing, or a redraw that says nothing', () => {
    setup();
    found();
    attention.found();
    status(null);
    expect(unknown()).toBe(true);
  });

  it('takes a program that stays quiet for idle after 1.5 s, and says so', () => {
    setup();
    found();
    attention.found();
    const changed = vi.fn();
    attention.onChange(changed);
    at(1400);
    attention.sweep();
    expect(unknown()).toBe(true);
    expect(changed).not.toHaveBeenCalled();
    at(1500);
    attention.sweep();
    expect(unknown()).toBe(false);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('does not wait forever for terminals that cannot be looked up', () => {
    setup();
    at(10_000);
    attention.sweep();
    expect(unknown('b')).toBe(false);
  });

  it('tells at once that a program waits for the person', () => {
    setup();
    found();
    status({ state: 'blocked', kind: 'question' });
    expect(attention.statusOf('a').attentionReason).toBe('blocked');
    expect(edges).toHaveLength(1);
    expect(unknown()).toBe(false);
  });
});
