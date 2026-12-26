import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, waitFor } from 'storybook/test';
import { SceneGround } from '../../../../packages/client/themes/scene-ground';

const meta = {
  title: 'Surfaces/Theme scene',
  component: SceneGround,
  args: { themeId: 'liquid-night', options: { colour: 'magenta' }, reduceMotion: false },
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

export const Magenta: StoryObj<typeof meta> = {};
export const Violet: StoryObj<typeof meta> = { args: { options: { colour: 'violet' } } };
export const Ember: StoryObj<typeof meta> = { args: { options: { colour: 'ember' } } };
export const Lagoon: StoryObj<typeof meta> = { args: { options: { colour: 'lagoon' } } };
export const Still: StoryObj<typeof meta> = { args: { reduceMotion: true } };
