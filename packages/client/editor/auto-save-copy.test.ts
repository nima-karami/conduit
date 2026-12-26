import { expect, it } from 'vitest';
import { AUTO_SAVE_COPY } from './auto-save-copy';

it('a conflict only mentions paused auto-save when enabled', () => {
  expect(AUTO_SAVE_COPY.changedOnDisk('notes.txt', 'off')).toBe('notes.txt changed on disk.');
  expect(AUTO_SAVE_COPY.changedOnDisk('notes.txt', 'afterDelay')).toBe(
    'notes.txt changed on disk. Auto-save is paused for this file.',
  );
});
