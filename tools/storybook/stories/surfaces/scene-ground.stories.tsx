import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, waitFor } from 'storybook/test';
import { SceneGround } from '../../../../packages/client/themes/scene-ground';

const meta = {
  title: 'Surfaces/Theme scene',
  component: SceneGround,
  args: { themeId: 'liquid-night', options: { background: 'liquid-night', colour: 'magenta' } },
  // A machine without a GPU draws nothing, so the story settles on either outcome.
  play: async ({ canvasElement }) => {
    await waitFor(
      () => {
        const ground = canvasElement.querySelector<HTMLElement>('[data-scene]');
        expect(ground?.dataset.scene).toMatch(/^(drawn|off)$/);
        expect(ground).toHaveAttribute('aria-hidden', 'true');
      },
      { timeout: 10_000 },
    );
  },
} satisfies Meta<typeof SceneGround>;
export default meta;

const look = (background: string, colour: string): StoryObj<typeof meta> => ({
  args: { options: { background, colour } },
});

export const Magenta: StoryObj<typeof meta> = {};
export const Violet = look('liquid-night', 'violet');
export const Ember = look('liquid-night', 'ember');
export const Lagoon = look('liquid-night', 'lagoon');
export const Mist = look('mist', 'dusk');
export const Dunes = look('dunes', 'rust');
export const StarTrails = look('star-trails', 'indigo');
export const Paper = look('paper', 'coral');
export const Still: StoryObj<typeof meta> = { globals: { reduceMotion: 'on' } };
