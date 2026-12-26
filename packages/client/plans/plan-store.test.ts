import { beforeEach, describe, expect, it, vi } from 'vitest';
import { splitPlan } from '../../workspace/plans/plan-blocks';
import type { PlanComment, PlanCommentsData } from '../../workspace/plans/plan-comments';
import type { HostToWebview, WebviewToHost } from '../../workspace/protocol';
import {
  baselineFor,
  getPlanState,
  loadPlan,
  markPending,
  markViewed,
  patchPlanComments,
  planExternalChanges,
  planKey,
  resolveConflict,
  subscribePlans,
  writePlan,
} from './plan-store';

const bus = vi.hoisted(() => ({
  posted: [] as WebviewToHost[],
  emit: (_m: HostToWebview): void => {},
}));

vi.mock('../bridge', () => ({
  post: (m: WebviewToHost) => {
    bus.posted.push(m);
  },
  subscribe: (cb: (m: HostToWebview) => void) => {
    bus.emit = cb;
    return () => {};
  },
}));

const ROOT = 'C:/work/repo';

const A = '# Title\n\nAlpha paragraph.\n';
const B = '# Title\n\nBeta paragraph.\n';

const hashesOf = (md: string): string[] => splitPlan(md).blocks.map((b) => b.hash);

const doc = (
  slug: string,
  markdown: string | null,
  origin: 'load' | 'external' | 'write-ack',
): Extract<HostToWebview, { type: 'plan:doc' }> => ({
  type: 'plan:doc',
  root: ROOT,
  slug,
  markdown,
  origin,
});

const commentsMsg = (
  slug: string,
  comments: PlanCommentsData,
  origin: 'load' | 'external' | 'ack',
): HostToWebview => ({ type: 'plan:comments', root: ROOT, slug, comments, origin });

const empty: PlanCommentsData = { version: 1, comments: [] };

const comment = (id: string, text: string, author: 'human' | 'agent' = 'human'): PlanComment => ({
  id,
  author,
  text,
  anchor: { index: 1, hash: 'h1', snippet: 'Alpha paragraph.' },
  status: 'open',
  createdAt: '2026-09-19T10:00:00.000Z',
});

/** Every test owns its own key: the store is a module singleton and never drops an entry. */
function open(slug: string, markdown: string | null = A, data: PlanCommentsData = empty): void {
  loadPlan(ROOT, slug);
  bus.emit(doc(slug, markdown, 'load'));
  bus.emit(commentsMsg(slug, data, 'load'));
}

beforeEach(() => {
  bus.posted.length = 0;
});

describe('plan store', () => {
  it('load posts plan:load once per key', () => {
    expect(getPlanState(ROOT, 'once')).toBeUndefined();

    loadPlan(ROOT, 'once');
    loadPlan(ROOT, 'once');
    loadPlan(ROOT, 'other');

    expect(bus.posted).toEqual([
      { type: 'plan:load', root: ROOT, slug: 'once' },
      { type: 'plan:load', root: ROOT, slug: 'other' },
    ]);
    expect(getPlanState(ROOT, 'once')?.status).toBe('loading');
    expect(planKey(ROOT, 'once')).toBe(`${ROOT}::once`);
  });

  it('plan:doc load fills disk; plan:comments load fills comments', () => {
    loadPlan(ROOT, 'fill');
    bus.emit(doc('fill', A, 'load'));
    expect(getPlanState(ROOT, 'fill')?.status).toBe('ready');
    expect(getPlanState(ROOT, 'fill')?.disk).toBe(A);
    expect(getPlanState(ROOT, 'fill')?.comments.comments).toEqual([]);

    bus.emit(commentsMsg('fill', { version: 1, comments: [comment('c1', 'why?')] }, 'load'));
    expect(getPlanState(ROOT, 'fill')?.comments.comments.map((c) => c.id)).toEqual(['c1']);
    expect(getPlanState(ROOT, 'fill')?.disk).toBe(A);

    loadPlan(ROOT, 'gone');
    bus.emit(doc('gone', null, 'load'));
    expect(getPlanState(ROOT, 'gone')?.status).toBe('not-found');
    expect(getPlanState(ROOT, 'gone')?.disk).toBeNull();
  });

  it('a plan with no stored baseline is seeded from the loaded disk hashes', () => {
    open('seed');
    expect(baselineFor(ROOT, 'seed').blockHashes).toEqual(hashesOf(A));

    const stored = { at: '2026-01-01T00:00:00.000Z', blockHashes: ['kept'] };
    open('stored', A, { version: 1, baseline: stored, comments: [] });
    expect(baselineFor(ROOT, 'stored')).toEqual(stored);
  });

  it('does not seed a baseline from a plan whose markdown has not landed yet', () => {
    loadPlan(ROOT, 'reordered');
    bus.emit(commentsMsg('reordered', empty, 'load'));
    expect(baselineFor(ROOT, 'reordered').blockHashes).toEqual([]);

    bus.emit(doc('reordered', A, 'load'));
    expect(baselineFor(ROOT, 'reordered').blockHashes).toEqual(hashesOf(A));
  });

  it('external while clean replaces disk, sets agentChanged to the new hashes and advances the baseline', () => {
    open('ext');
    bus.emit(doc('ext', B, 'external'));

    const state = getPlanState(ROOT, 'ext');
    expect(state?.disk).toBe(B);
    expect(state?.status).toBe('ready');
    expect(state?.conflict).toBeNull();
    expect([...(state?.agentChanged ?? [])]).toEqual(
      hashesOf(B).filter((h) => !hashesOf(A).includes(h)),
    );
    expect(baselineFor(ROOT, 'ext').blockHashes).toEqual(hashesOf(B));
  });

  it('external while pendingWrite sets conflict and leaves disk and baseline', () => {
    open('clash');
    writePlan(ROOT, 'clash', '# Title\n\nMine.\n');
    expect(getPlanState(ROOT, 'clash')?.pendingWrite).toBe(true);

    bus.emit(doc('clash', B, 'external'));

    const state = getPlanState(ROOT, 'clash');
    expect(state?.conflict).toEqual({ theirs: B });
    expect(state?.disk).toBe(A);
    expect([...(state?.agentChanged ?? [])]).toEqual([]);
    expect(baselineFor(ROOT, 'clash').blockHashes).toEqual(hashesOf(A));
  });

  it('markPending makes an external write inside the debounce window a conflict, posting nothing', () => {
    open('dirty');
    bus.posted.length = 0;
    markPending(ROOT, 'dirty');
    expect(getPlanState(ROOT, 'dirty')?.pendingWrite).toBe(true);
    expect(bus.posted).toEqual([]);

    bus.emit(doc('dirty', B, 'external'));

    const state = getPlanState(ROOT, 'dirty');
    expect(state?.conflict).toEqual({ theirs: B });
    expect(state?.disk).toBe(A);

    // The debounce elapsing after the conflict must not put the human's bytes on disk.
    writePlan(ROOT, 'dirty', '# Title\n\nMine.\n');
    expect(bus.posted).toEqual([]);
  });

  it('resolveConflict theirs adopts theirs and clears conflict; mine posts plan:write with mine', () => {
    open('theirs');
    writePlan(ROOT, 'theirs', '# Title\n\nMine.\n');
    bus.emit(doc('theirs', B, 'external'));
    resolveConflict(ROOT, 'theirs', 'theirs', '# Title\n\nMine.\n');

    const adopted = getPlanState(ROOT, 'theirs');
    expect(adopted?.conflict).toBeNull();
    expect(adopted?.disk).toBe(B);
    expect(adopted?.pendingWrite).toBe(false);
    expect([...(adopted?.agentChanged ?? [])]).toEqual(
      hashesOf(B).filter((h) => !hashesOf(A).includes(h)),
    );
    expect(baselineFor(ROOT, 'theirs').blockHashes).toEqual(hashesOf(B));

    const MINE = '# Title\n\nMine only.\n';
    open('mine');
    writePlan(ROOT, 'mine', MINE);
    bus.emit({ ...doc('mine', B, 'external'), writeRefused: true });
    bus.posted.length = 0;
    resolveConflict(ROOT, 'mine', 'mine', MINE);

    const kept = getPlanState(ROOT, 'mine');
    expect(kept?.conflict).toBeNull();
    expect(kept?.disk).toBe(B);
    expect(kept?.draft).toBe(MINE);
    expect(kept?.pendingWrite).toBe(true);
    expect(bus.posted).toEqual([
      { type: 'plan:write', root: ROOT, slug: 'mine', markdown: MINE, base: B },
    ]);
  });

  const bases = (): (string | null)[] =>
    bus.posted.flatMap((m) => (m.type === 'plan:write' ? [m.base] : []));

  it('a write names the version it was based on: the disk, or the write still in flight', () => {
    const C = '# Title\n\nGamma paragraph.\n';
    open('base');
    writePlan(ROOT, 'base', B);
    writePlan(ROOT, 'base', C);
    expect(bases()).toEqual([A]);

    // The first ack does not settle the second write, so an agent edit now is still a conflict.
    bus.emit(doc('base', B, 'write-ack'));
    expect(bases()).toEqual([A, B]);
    expect(getPlanState(ROOT, 'base')?.pendingWrite).toBe(true);
    bus.emit(doc('base', C, 'write-ack'));
    expect(getPlanState(ROOT, 'base')?.pendingWrite).toBe(false);
  });

  it('a version another window loads while the human types is a conflict, not their base', () => {
    open('moved');
    markPending(ROOT, 'moved');
    bus.emit(doc('moved', B, 'load'));
    expect(getPlanState(ROOT, 'moved')).toMatchObject({ disk: A, conflict: { theirs: B } });
    writePlan(ROOT, 'moved', '# Title\n\nMine.\n');
    expect(bases()).toEqual([]);
  });

  it('typing that starts while a write is in flight is based on that write', () => {
    const C = '# Title\n\nGamma paragraph.\n';
    open('pause');
    writePlan(ROOT, 'pause', B);
    markPending(ROOT, 'pause');
    writePlan(ROOT, 'pause', C);
    expect(bases()).toEqual([A]);
    bus.emit(doc('pause', B, 'write-ack'));
    expect(bases()).toEqual([A, B]);
  });

  it('later keystrokes keep the version the typing started from', () => {
    const C = '# Title\n\nGamma paragraph.\n';
    open('keys');
    writePlan(ROOT, 'keys', B);
    markPending(ROOT, 'keys');
    bus.emit(doc('keys', B, 'write-ack'));
    writePlan(ROOT, 'keys', C);
    markPending(ROOT, 'keys');
    markPending(ROOT, 'keys');
    writePlan(ROOT, 'keys', '# Title\n\nMine.\n');
    expect(bases()).toEqual([A, B]);
    bus.emit(doc('keys', C, 'write-ack'));
    expect(bases()).toEqual([A, B, C]);
  });

  it('a conflict outlives the ack of an earlier write when the agent edits again', () => {
    const C = '# Title\n\nGamma paragraph.\n';
    open('standing');
    writePlan(ROOT, 'standing', B);
    bus.emit(doc('standing', A, 'external'));
    bus.emit(doc('standing', B, 'write-ack'));
    markPending(ROOT, 'standing');
    bus.emit(doc('standing', C, 'external'));
    expect(getPlanState(ROOT, 'standing')?.conflict).toEqual({ theirs: C });
  });

  it('typing that follows a posted write outlives its ack and conflicts with an agent edit', () => {
    open('typing');
    writePlan(ROOT, 'typing', B);
    markPending(ROOT, 'typing');
    bus.emit(doc('typing', B, 'write-ack'));
    expect(getPlanState(ROOT, 'typing')?.pendingWrite).toBe(true);

    bus.emit(doc('typing', A, 'external'));
    expect(getPlanState(ROOT, 'typing')?.conflict).toEqual({ theirs: A });
  });

  it('a second agent edit during a conflict replaces theirs, and Keep mine is based on it', () => {
    const C = '# Title\n\nGamma paragraph.\n';
    open('again');
    writePlan(ROOT, 'again', '# Title\n\nMine.\n');
    bus.emit({ ...doc('again', B, 'external'), writeRefused: true });
    bus.emit(doc('again', C, 'external'));
    expect(getPlanState(ROOT, 'again')?.conflict).toEqual({ theirs: C });

    bus.posted.length = 0;
    resolveConflict(ROOT, 'again', 'mine', '# Title\n\nMine.\n');
    expect(bases()).toEqual([C]);
  });

  it('the watcher and a refused write reporting one version announce it once', () => {
    const heard: string[] = [];
    const stop = planExternalChanges().subscribe((_root, slug) => heard.push(slug));
    open('twice');
    writePlan(ROOT, 'twice', '# Title\n\nMine.\n');
    bus.emit(doc('twice', B, 'external'));
    bus.emit(doc('twice', B, 'external'));
    stop();
    expect(heard).toEqual(['twice']);
  });

  it('a retry after a failed write is based on what the file still holds', () => {
    open('failed');
    writePlan(ROOT, 'failed', B);
    markPending(ROOT, 'failed');
    bus.emit({ type: 'plan:error', root: ROOT, slug: 'failed', op: 'write', message: 'disk full' });
    writePlan(ROOT, 'failed', B);
    expect(bases()).toEqual([A, A]);
  });

  // After an engine restart every open plan is loaded again, and another window's load arrives here too.
  describe('a plan that is loaded again', () => {
    const MINE = '# Title\n\nMine.\n';
    const lostSave = (slug: string) =>
      bus.emit({
        type: 'plan:error',
        root: ROOT,
        slug,
        op: 'write',
        message: 'engine away',
        uncertain: true,
      });

    it('marks what the agent changed meanwhile, and announces it', () => {
      open('back');
      const heard: string[] = [];
      const stop = planExternalChanges().subscribe((_root, slug) => heard.push(slug));
      bus.emit(doc('back', A, 'load'));
      expect(heard).toEqual([]);
      bus.emit(doc('back', B, 'load'));
      stop();
      expect(heard).toEqual(['back']);
      const changed = hashesOf(B).filter((hash) => !hashesOf(A).includes(hash));
      expect([...(getPlanState(ROOT, 'back')?.agentChanged ?? [])]).toEqual(changed);
      expect(getPlanState(ROOT, 'back')?.disk).toBe(B);
    });

    it('keeps text whose save failed, and shows the conflict', () => {
      for (const origin of ['load', 'external'] as const) {
        const slug = `kept-${origin}`;
        open(slug);
        markPending(ROOT, slug);
        writePlan(ROOT, slug, MINE);
        lostSave(slug);
        bus.emit(doc(slug, B, origin));
        expect(getPlanState(ROOT, slug)).toMatchObject({ disk: A, conflict: { theirs: B } });
        resolveConflict(ROOT, slug, 'mine', MINE);
        expect(bases()).toEqual([A, B]);
        bus.posted.length = 0;
      }
    });

    it('forgets the failed save once the human takes the version of the agent', () => {
      open('theirs-after');
      writePlan(ROOT, 'theirs-after', MINE);
      lostSave('theirs-after');
      bus.emit(doc('theirs-after', B, 'load'));
      resolveConflict(ROOT, 'theirs-after', 'theirs', '');
      expect(getPlanState(ROOT, 'theirs-after')).toMatchObject({
        disk: B,
        saveError: null,
        pendingWrite: false,
      });
    });

    it('takes a save that landed without an answer for saved, not for a change by the agent', () => {
      open('landed');
      writePlan(ROOT, 'landed', MINE);
      lostSave('landed');
      bus.emit(doc('landed', MINE, 'load'));
      expect(getPlanState(ROOT, 'landed')).toMatchObject({
        disk: MINE,
        saveError: null,
        pendingWrite: false,
        conflict: null,
        agentChanged: new Set(),
      });

      open('landed-typing');
      writePlan(ROOT, 'landed-typing', MINE);
      lostSave('landed-typing');
      markPending(ROOT, 'landed-typing');
      bus.emit(doc('landed-typing', MINE, 'load'));
      expect(getPlanState(ROOT, 'landed-typing')?.pendingWrite).toBe(true);
      bus.posted.length = 0;
      writePlan(ROOT, 'landed-typing', B);
      expect(bases()).toEqual([MINE]);
    });

    it('leaves a save under way to its own answer', () => {
      open('under-way');
      writePlan(ROOT, 'under-way', MINE);
      bus.emit(doc('under-way', MINE, 'load'));
      expect(getPlanState(ROOT, 'under-way')).toMatchObject({ pendingWrite: true, conflict: null });
      bus.emit(doc('under-way', MINE, 'write-ack'));
      expect(getPlanState(ROOT, 'under-way')).toMatchObject({ disk: MINE, pendingWrite: false });
    });
  });

  it('Recreate empty is based on no file, and shows a plan the agent wrote back first', () => {
    open('raced');
    bus.emit(doc('raced', null, 'external'));
    writePlan(ROOT, 'raced', '# raced\n');
    expect(bases()).toEqual([null]);

    bus.emit(doc('raced', B, 'external'));
    const state = getPlanState(ROOT, 'raced');
    expect(state?.status).toBe('not-found');
    expect(state?.draft).toBe('# raced\n');
    expect(state?.conflict).toEqual({ theirs: B });
  });

  it('write-ack clears pendingWrite and saveError', () => {
    open('ack');
    writePlan(ROOT, 'ack', B);
    bus.emit({ type: 'plan:error', root: ROOT, slug: 'ack', op: 'write', message: 'disk full' });
    expect(getPlanState(ROOT, 'ack')?.saveError).toBe('disk full');

    writePlan(ROOT, 'ack', B);
    expect(getPlanState(ROOT, 'ack')?.pendingWrite).toBe(true);

    bus.emit(doc('ack', B, 'write-ack'));
    const state = getPlanState(ROOT, 'ack');
    expect(state?.pendingWrite).toBe(false);
    expect(state?.saveError).toBeNull();
    expect(state?.readOnly).toBe(false);
    expect(state?.disk).toBe(B);
  });

  it('write-ack recomputes status, so Recreate empty brings a deleted plan back', () => {
    open('recreated');
    bus.emit(doc('recreated', null, 'external'));
    expect(getPlanState(ROOT, 'recreated')?.status).toBe('not-found');

    writePlan(ROOT, 'recreated', B);
    bus.emit(doc('recreated', B, 'write-ack'));

    const state = getPlanState(ROOT, 'recreated');
    expect(state?.status).toBe('ready');
    expect(state?.disk).toBe(B);
    expect(state?.pendingWrite).toBe(false);
  });

  it('write-ack clears a load error the source view was opened over', () => {
    open('ackerror');
    bus.emit({
      type: 'plan:error',
      root: ROOT,
      slug: 'ackerror',
      op: 'load',
      message: 'not valid UTF-8',
    });
    expect(getPlanState(ROOT, 'ackerror')?.status).toBe('error');

    writePlan(ROOT, 'ackerror', B);
    bus.emit(doc('ackerror', B, 'write-ack'));

    const state = getPlanState(ROOT, 'ackerror');
    expect(state?.status).toBe('ready');
    expect(state?.error).toBeUndefined();
  });

  it('write-ack prunes agent-changed hashes its own bytes removed, and claims none of them', () => {
    const C = '# Title\n\nGamma paragraph.\n';
    open('ackmarks');
    bus.emit(doc('ackmarks', B, 'external'));
    expect([...(getPlanState(ROOT, 'ackmarks')?.agentChanged ?? [])]).toHaveLength(1);

    writePlan(ROOT, 'ackmarks', C);
    bus.emit(doc('ackmarks', C, 'write-ack'));

    // The marked block is gone, and the block the HUMAN just wrote is not the agent's.
    expect([...(getPlanState(ROOT, 'ackmarks')?.agentChanged ?? [])]).toEqual([]);
    expect(baselineFor(ROOT, 'ackmarks').blockHashes).toEqual(hashesOf(B));
  });

  it('write-ack leaves a conflict raised while it was in flight for the human to resolve', () => {
    open('ackclash');
    writePlan(ROOT, 'ackclash', B);
    const external = '# Other\n';
    bus.emit(doc('ackclash', external, 'external'));
    expect(getPlanState(ROOT, 'ackclash')?.conflict).toEqual({ theirs: external });

    bus.emit(doc('ackclash', B, 'write-ack'));

    expect(getPlanState(ROOT, 'ackclash')?.conflict).toEqual({ theirs: external });
  });

  it('plan:comments ack never touches pendingWrite or disk', () => {
    open('isolate');
    writePlan(ROOT, 'isolate', B);

    bus.emit(commentsMsg('isolate', { version: 1, comments: [comment('c9', 'note')] }, 'ack'));

    const state = getPlanState(ROOT, 'isolate');
    expect(state?.pendingWrite).toBe(true);
    expect(state?.disk).toBe(A);
    expect(state?.commentsError).toBeNull();
    expect(state?.comments.comments.map((c) => c.id)).toEqual(['c9']);
  });

  it('patchPlanComments applies optimistically and posts', () => {
    open('optimistic');
    const added = comment('c1', 'why this block?');
    patchPlanComments(ROOT, 'optimistic', { type: 'add', comment: added });

    expect(getPlanState(ROOT, 'optimistic')?.comments.comments).toEqual([added]);
    expect(bus.posted.at(-1)).toEqual({
      type: 'plan:setComments',
      root: ROOT,
      slug: 'optimistic',
      patch: { type: 'add', comment: added },
    });
  });

  it('external comments merge by id', () => {
    open('merge');
    patchPlanComments(ROOT, 'merge', { type: 'add', comment: comment('c1', 'my edited text') });

    bus.emit(
      commentsMsg(
        'merge',
        { version: 1, comments: [comment('c1', 'stale text'), comment('c2', 'agent', 'agent')] },
        'external',
      ),
    );

    const merged = getPlanState(ROOT, 'merge')?.comments.comments ?? [];
    expect(merged.map((c) => c.id)).toEqual(['c1', 'c2']);
    expect(merged[0].text).toBe('my edited text');
  });

  it('planExternalChanges notifies root+slug on external', () => {
    const seen: string[] = [];
    const off = planExternalChanges().subscribe((root, slug) => {
      seen.push(`${root}|${slug}`);
    });

    open('watched');
    bus.emit(doc('watched', B, 'external'));
    bus.emit(doc('never-loaded', B, 'external'));

    expect(seen).toEqual([`${ROOT}|watched`, `${ROOT}|never-loaded`]);
    expect(getPlanState(ROOT, 'never-loaded')).toBeUndefined();

    off();
    bus.emit(doc('watched', A, 'external'));
    expect(seen).toHaveLength(2);
  });

  it('plan:error write with EPERM sets readOnly; other write errors set saveError', () => {
    open('locked');
    bus.emit({
      type: 'plan:error',
      root: ROOT,
      slug: 'locked',
      op: 'write',
      message: 'EPERM: operation not permitted, open plan.md',
    });
    expect(getPlanState(ROOT, 'locked')?.readOnly).toBe(true);
    expect(getPlanState(ROOT, 'locked')?.saveError).toBeNull();

    bus.posted.length = 0;
    writePlan(ROOT, 'locked', B);
    expect(bus.posted).toEqual([]);

    open('failed');
    bus.emit({
      type: 'plan:error',
      root: ROOT,
      slug: 'failed',
      op: 'write',
      message: 'ENOSPC: no space left on device',
    });
    expect(getPlanState(ROOT, 'failed')?.saveError).toBe('ENOSPC: no space left on device');
    expect(getPlanState(ROOT, 'failed')?.readOnly).toBe(false);
  });

  it('plan:error comments sets commentsError', () => {
    open('badcomments');
    writePlan(ROOT, 'badcomments', B);
    bus.emit({
      type: 'plan:error',
      root: ROOT,
      slug: 'badcomments',
      op: 'comments',
      message: 'comments file is not writable',
    });

    const state = getPlanState(ROOT, 'badcomments');
    expect(state?.commentsError).toBe('comments file is not writable');
    expect(state?.saveError).toBeNull();
    expect(state?.pendingWrite).toBe(true);

    bus.emit(commentsMsg('badcomments', empty, 'ack'));
    expect(getPlanState(ROOT, 'badcomments')?.commentsError).toBeNull();
  });

  it('plan:error load sets the error status', () => {
    loadPlan(ROOT, 'broken');
    bus.emit({ type: 'plan:error', root: ROOT, slug: 'broken', op: 'load', message: 'EBUSY' });
    expect(getPlanState(ROOT, 'broken')?.status).toBe('error');
    expect(getPlanState(ROOT, 'broken')?.error).toBe('EBUSY');
  });

  it('markViewed drops one hash from agentChanged', () => {
    open('viewed');
    bus.emit(doc('viewed', B, 'external'));
    const changed = [...(getPlanState(ROOT, 'viewed')?.agentChanged ?? [])];
    expect(changed).toHaveLength(1);

    markViewed(ROOT, 'viewed', changed[0]);
    expect([...(getPlanState(ROOT, 'viewed')?.agentChanged ?? [])]).toEqual([]);
  });

  it("a raw win32 root and the host's normalized root address the same entry", () => {
    const raw = 'G:\\Work\\Repo';
    loadPlan(raw, 'keyed');
    expect(bus.posted).toEqual([{ type: 'plan:load', root: raw, slug: 'keyed' }]);

    bus.emit({
      type: 'plan:doc',
      root: 'g:/work/repo',
      slug: 'keyed',
      markdown: A,
      origin: 'load',
    });

    expect(getPlanState(raw, 'keyed')?.status).toBe('ready');
    expect(getPlanState(raw, 'keyed')?.disk).toBe(A);
  });

  it('replaces the entry object on every change so useSyncExternalStore sees it', () => {
    open('stable');
    const first = getPlanState(ROOT, 'stable');
    expect(getPlanState(ROOT, 'stable')).toBe(first);

    let notified = 0;
    const off = subscribePlans(() => {
      notified += 1;
    });
    writePlan(ROOT, 'stable', B);
    expect(getPlanState(ROOT, 'stable')).not.toBe(first);
    expect(notified).toBe(2);
    expect(getPlanState(ROOT, 'stable')).toMatchObject({
      draft: B,
      pendingWrite: true,
      writing: true,
    });

    off();
    bus.emit(doc('stable', B, 'write-ack'));
    expect(notified).toBe(2);
    expect(getPlanState(ROOT, 'stable')).toMatchObject({
      disk: B,
      pendingWrite: false,
      writing: false,
    });
  });
});
