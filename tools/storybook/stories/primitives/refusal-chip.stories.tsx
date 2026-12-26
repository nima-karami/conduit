import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { RefusalChip } from '../../../../packages/client/requests/refusal-chip';
import { LONG_TEXT } from '../../fixtures/base';

const meta = {
  title: 'Primitives/RefusalChip',
  component: RefusalChip,
  parameters: { layout: 'centered' },

  args: {
    sessionName: 'Documentation review',
    onClick: fn(),
    data: { count: 2, latest: { id: 'review-refusal', at: '2026-01-15T09:46:00Z' } },
  },
} satisfies Meta<typeof RefusalChip>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Detailed: Story = {};
export const Compact: Story = { args: { compact: true } };
export const Hidden: Story = { args: { data: undefined } };
export const LongName: Story = { args: { sessionName: LONG_TEXT } };
