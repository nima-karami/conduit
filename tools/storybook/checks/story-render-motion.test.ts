import { expect, it } from 'vitest';
import { storyMedia } from './render-judge.mjs';

it('keeps browser and app motion reduced in every render and enables forced colours on request', () => {
  const plain = { reducedMotion: 'reduce', forcedColors: 'none' };
  expect(storyMedia()).toEqual({ media: plain, global: 'off' });
  expect(storyMedia({ forcedColors: 'none' })).toEqual({ media: plain, global: 'off' });
  expect(storyMedia({ forcedColors: 'active' })).toEqual({
    media: { reducedMotion: 'reduce', forcedColors: 'active' },
    global: 'off',
  });
});
