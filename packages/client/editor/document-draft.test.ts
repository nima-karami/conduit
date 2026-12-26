import { expect, it, vi } from 'vitest';
import { DocumentDraft } from './document-draft';

function document() {
  const writes: { value: string; base: string; id: number }[] = [];
  const read = vi.fn();
  const draft = new DocumentDraft<string, string>({
    version: (text) => text,
    read,
    write({ value }, base, id) {
      writes.push({ value, base, id });
    },
  });
  draft.receive('first');
  return { draft, writes, read };
}

it('sends only the latest queued edit once the first write is confirmed on disk', () => {
  const { draft, writes } = document();
  draft.stage('second');
  draft.flush();
  draft.stage('third');
  draft.flush();
  draft.stage('fourth');
  draft.flush();
  expect(writes.map(({ value }) => value)).toEqual(['second']);

  draft.result(writes[0].id, { status: 'failed', message: 'Connection lost', uncertain: true });
  draft.receive('second');
  expect(writes.map(({ value, base }) => [value, base])).toEqual([
    ['second', 'first'],
    ['fourth', 'second'],
  ]);
  expect(draft.snapshot()).toMatchObject({ edit: { value: 'fourth' }, saving: true });

  draft.result(writes[0].id, { status: 'saved' });
  expect(draft.snapshot().edit?.value).toBe('fourth');
  draft.result(writes[1].id, { status: 'saved' });
  expect(draft.snapshot()).toMatchObject({ disk: 'fourth', edit: undefined });
});

it('keeps a refused edit until its version is explicitly resolved', () => {
  const { draft, writes } = document();
  draft.stage('mine');
  draft.flush();
  draft.result(writes[0].id, { status: 'conflict', value: 'theirs' });
  draft.flush();
  expect(writes).toHaveLength(1);
  expect(draft.snapshot()).toMatchObject({
    edit: { value: 'mine' },
    disk: 'theirs',
    conflict: true,
  });

  draft.keep();
  expect(writes[1]).toMatchObject({ value: 'mine', base: 'theirs' });
  draft.result(writes[1].id, { status: 'saved' });
  expect(draft.snapshot()).toMatchObject({ disk: 'mine', edit: undefined, conflict: false });
});

it('keeps the legacy-engine edit unsaved until a read confirms its bytes', () => {
  vi.useFakeTimers();
  try {
    const { draft, writes } = document();
    draft.stage('mine');
    draft.flush();
    vi.advanceTimersByTime(5_000);
    expect(draft.snapshot()).toMatchObject({ edit: { value: 'mine' }, saving: false });
    draft.receive('first', false);
    expect(draft.snapshot().edit?.value).toBe('mine');
    expect(writes).toHaveLength(2);
    vi.advanceTimersByTime(5_000);
    draft.receive('first', false);
    expect(writes).toHaveLength(2);
    expect(draft.snapshot().edit?.value).toBe('mine');
    draft.receive('mine', false);
    expect(draft.snapshot()).toMatchObject({ disk: 'mine', edit: undefined });
  } finally {
    vi.useRealTimers();
  }
});

it('treats the bytes in a version refusal as confirmation when they match the edit', () => {
  const { draft, writes } = document();
  draft.stage('mine');
  draft.flush();
  draft.result(writes[0].id, { status: 'conflict', value: 'mine' });
  expect(draft.snapshot()).toMatchObject({
    disk: 'mine',
    edit: undefined,
    conflict: false,
    saving: false,
  });
});

it('uses a matching refused write as the base for a newer queued edit', () => {
  const { draft, writes } = document();
  draft.stage('mine');
  draft.flush();
  draft.stage('newer');
  draft.flush();
  draft.result(writes[0].id, { status: 'conflict', value: 'mine' });
  expect(writes[1]).toMatchObject({ value: 'newer', base: 'mine' });
  expect(draft.snapshot()).toMatchObject({
    edit: { value: 'newer' },
    saving: true,
    conflict: false,
  });
  draft.result(writes[1].id, { status: 'saved' });
});

it('discards an in-flight save so its late answer cannot settle a later edit', () => {
  const { draft, writes } = document();
  draft.stage('discarded');
  draft.flush();
  draft.discard();
  draft.stage('keep');
  draft.flush();
  expect(writes[1]).toMatchObject({ value: 'keep', base: 'first' });
  draft.result(writes[0].id, { status: 'saved' });
  expect(draft.snapshot()).toMatchObject({ disk: 'first', edit: { value: 'keep' }, saving: true });
  draft.result(writes[1].id, { status: 'saved' });
  expect(draft.snapshot()).toMatchObject({ disk: 'keep', edit: undefined });
});

it('rechecks an uncertain save without asking to watch the project again', () => {
  vi.useFakeTimers();
  try {
    const { draft, writes, read } = document();
    draft.read();
    draft.stage('mine');
    draft.flush();
    draft.result(writes[0].id, { status: 'failed', message: 'Lost connection', uncertain: true });
    draft.flush();
    vi.advanceTimersToNextTimer();
    expect(read.mock.calls).toEqual([[true], [false], [false]]);
  } finally {
    vi.useRealTimers();
  }
});
