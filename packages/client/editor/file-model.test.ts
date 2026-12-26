// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({
  setValue: vi.fn(),
  saves: { attach: vi.fn(), markConflict: vi.fn() },
}));
vi.mock('monaco-editor', () => ({
  editor: { getModel: () => null, createModel: () => ({ setValue: fake.setValue }) },
}));
vi.mock('./file-saves', () => ({ fileSaves: fake.saves }));
vi.mock('../project-index', () => ({ fileUri: (path: string) => path }));
vi.mock('../monaco/monaco-languages', () => ({ ensureTokenizer() {} }));

import { FILE_GONE } from '@conduit/workspace/file-gone';
import { restoreText } from './file-model';

const file = (more: object = {}) => ({
  path: '/w/note.md',
  content: 'old',
  language: 'markdown',
  truncated: false,
  binary: false,
  ...more,
});
const kept = { baseline: 'old', text: 'mine', conflict: false };
beforeEach(() => void vi.clearAllMocks());

it('is unsaved work in a file that is as it was', () => {
  expect(restoreText(file(), kept)).toBe(true);
  expect(fake.saves.attach).toHaveBeenCalledBefore(fake.setValue);
  expect(fake.setValue).toHaveBeenCalledWith('mine');
  expect(fake.saves.markConflict).not.toHaveBeenCalled();
});

it.each([
  ['changed', { content: 'theirs', hash: 'b'.repeat(64) }],
  ['deleted', { content: '', error: FILE_GONE }],
])('is a conflict in a file that was %s meanwhile, so saving asks', (conflict, more) => {
  expect(restoreText(file(more), kept)).toBe(true);
  expect(fake.saves.markConflict).toHaveBeenCalledWith(
    '/w/note.md',
    conflict,
    ...(conflict === 'changed' ? ['b'.repeat(64)] : []),
  );
});

it('is still a conflict when the session ended before the person decided', () => {
  // By then the buffer's baseline is the newer file, so comparing with it finds nothing.
  restoreText(file({ content: 'theirs' }), { baseline: 'theirs', text: 'mine', conflict: true });
  expect(fake.saves.markConflict).toHaveBeenCalledWith('/w/note.md', 'changed', undefined);
});

it('is no conflict when the file already holds it', () => {
  restoreText(file({ content: 'mine' }), { ...kept, conflict: true });
  expect(fake.saves.markConflict).not.toHaveBeenCalled();
});

it('doesn’t touch a file that takes no text', () => {
  expect(restoreText(file({ truncated: true }), kept)).toBe(false);
  expect(restoreText(file({ binary: true }), kept)).toBe(false);
  expect(restoreText(file({ content: '', error: 'The machine is offline' }), kept)).toBe(false);
  expect(fake.setValue).not.toHaveBeenCalled();
});
