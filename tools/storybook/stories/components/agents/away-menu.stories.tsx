import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { AwayMenu } from '../../../../../packages/client/attention/away-menu';

const meta = {
  title: 'Components/Agents/AwayMenu',
  component: AwayMenu,
  parameters: { layout: 'centered' },

  args: {
    presence: { state: 'here', until: null, since: '2026-01-15T09:45:00Z', lastAway: null },
    now: Date.parse('2026-01-15T10:00:00Z'),
    onSetAway: fn(),
    onClose: fn(),
  },
} satisfies Meta<typeof AwayMenu>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Available: Story = {};
export const Away: Story = {
  args: {
    presence: {
      state: 'away',
      until: '2026-01-15T11:00:00Z',
      since: '2026-01-15T09:45:00Z',
      lastAway: null,
    },
  },
};
export const KeyboardFocused: Story = {
  play: async ({ canvas }) => {
    await userEvent.keyboard('{ArrowDown}');
    await expect(await canvas.findByRole('menuitem', { name: /tomorrow$/ })).toHaveFocus();
  },
};
