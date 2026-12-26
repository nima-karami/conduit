import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, waitFor } from 'storybook/test';
import { ThemeGround } from '../../../../packages/client/themes/theme-ground';

/** The ground as a page draws it: theme and colour come from settings. */
const meta = {
  title: 'Surfaces/Theme ground',
  component: ThemeGround,
  // A machine without a GPU draws nothing, so the story settles on either outcome.
  play: async ({ canvasElement }) => {
    await waitFor(
      () => {
        const ground = canvasElement.querySelector<HTMLElement>('[data-scene]');
        expect(ground?.dataset.scene).toMatch(/^(drawn|off)$/);
      },
      { timeout: 10_000 },
    );
  },
} satisfies Meta<typeof ThemeGround>;
export default meta;

export const FromSettings: StoryObj<typeof meta> = {};
