import { expect, it } from 'vitest';
import { afterPaste, type FilesClipboard } from './clipboard-paths';

it('a paste ends only the cut it was made of', () => {
  const cut: FilesClipboard = { op: 'move', paths: ['/a'] };
  const newer: FilesClipboard = { op: 'move', paths: ['/b'] };
  const copied: FilesClipboard = { op: 'copy', paths: ['/a'] };
  expect(afterPaste(cut, cut)).toBeNull();
  expect(afterPaste(newer, cut)).toBe(newer);
  expect(afterPaste(copied, copied)).toBe(copied);
});
