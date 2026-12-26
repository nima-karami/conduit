import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { EmptyState } from '../../../../packages/client/components/empty-state';
import { IconCheck } from '../../../../packages/client/icons';
import { LONG_TEXT } from '../../fixtures/base';

const meta = {
  title: 'Primitives/EmptyState',
  component: EmptyState,
  parameters: { layout: 'centered' },

  args: {
    title: 'No changes to review',
    hint: 'Changes appear here after you edit a file.',
    icon: <IconCheck size={20} />,
  },
} satisfies Meta<typeof EmptyState>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Inline: Story = {};
export const Panel: Story = { args: { variant: 'panel' } };
export const Pane: Story = { args: { variant: 'pane' } };
export const WithAction: Story = {
  args: {
    title: 'Workspace unavailable',
    hint: 'Reconnect to load this workspace.',
    role: 'alert',
    action: (
      <button type="button" className="btn" onClick={fn()}>
        Reconnect
      </button>
    ),
  },
};
export const LongText: Story = { args: { title: LONG_TEXT, hint: LONG_TEXT, variant: 'panel' } };
