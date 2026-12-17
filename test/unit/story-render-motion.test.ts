import { expect, it } from 'vitest';
import { motionSettings } from '../../storybook/checks/render-judge.mjs';

it('allows browser and app motion only when a story explicitly opts in', () => {
  expect(motionSettings(undefined)).toEqual({ media: 'reduce', global: 'on' });
  expect(motionSettings('reduced')).toEqual({ media: 'reduce', global: 'on' });
  expect(motionSettings('allowed')).toEqual({ media: 'no-preference', global: 'off' });
});
