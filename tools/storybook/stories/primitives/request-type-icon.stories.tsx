import type { Meta, StoryObj } from '@storybook/react-vite';

import { RequestTypeIcon } from '../../../../packages/client/requests/request-type-icon';
import { LONG_TEXT } from '../../fixtures/base';

const meta = {
  title: 'Primitives/RequestTypeIcon',
  component: RequestTypeIcon,
  parameters: { layout: 'centered' },

  args: { type: 'approve', label: 'Approval request' },
} satisfies Meta<typeof RequestTypeIcon>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Approval: Story = {};
export const Answer: Story = { args: { type: 'answer', label: 'Question' } };
export const Review: Story = { args: { type: 'review', label: 'Review request' } };
export const FromConduit: Story = { args: { conduit: true } };
export const LongLabel: Story = { args: { label: LONG_TEXT } };
