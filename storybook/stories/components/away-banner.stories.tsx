import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { AwayBanner } from '../../../webview/components/away-banner';

const meta = {
  title: 'Components/Agents/AwayBanner',
  component: AwayBanner,
  parameters: { layout: 'centered' },

  args: {
    presence: { state: 'away', until: null, since: '2026-01-15T09:45:00Z', lastAway: null },
    onBack: fn(),
  },
} satisfies Meta<typeof AwayBanner>;
export default meta;
type Story = StoryObj<typeof meta>;

export const UntilBack: Story = {};
export const ScheduledReturn: Story = {
  args: {
    presence: {
      state: 'away',
      until: '2026-01-15T11:00:00Z',
      since: '2026-01-15T09:45:00Z',
      lastAway: null,
    },
  },
};
export const Available: Story = {
  args: { presence: { state: 'here', until: null, since: '2026-01-15T09:45:00Z', lastAway: null } },
};
