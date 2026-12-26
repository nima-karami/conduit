import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { NeedsYouDigest } from '../../../../../packages/client/attention/needs-you-digest';

const meta = {
  title: 'Components/Messages/NeedsYouDigest',
  component: NeedsYouDigest,
  parameters: { layout: 'centered' },

  args: {
    counts: {
      from: '2026-01-15T08:30:00Z',
      to: '2026-01-15T10:00:00Z',
      durationLabel: '1 h 30 m',
      stillNeedYou: 2,
      wentWithDefault: 1,
      expired: 1,
      cleared: 3,
    },
    onDismiss: fn(),
    onShowHistory: fn(),
  },
} satisfies Meta<typeof NeedsYouDigest>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Summary: Story = {};
export const OnlyOpen: Story = {
  args: { counts: { ...meta.args.counts, wentWithDefault: 0, expired: 0, cleared: 0 } },
};
