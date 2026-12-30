import type { Meta, StoryObj } from '@storybook/react-vite';
import { MessageSquare } from 'lucide-react';
import { AttentionRow } from '../../../../../packages/client/attention/attention-row';

const meta = {
  title: 'Components/Messages/AttentionRow',
  component: AttentionRow,
  args: {
    entry: {
      key: 'message',
      kind: 'message',
      sessionId: null,
      threadId: 'thread',
      reason: 'message-to-you',
      handle: null,
    },
    icon: <MessageSquare size={16} />,
    name: 'Release notes',
    detail: 'All checks passed',
    place: 'Build bench',
    label: 'Release notes, All checks passed',
    time: '11m',
    onOpen: () => {},
  },
  decorators: [
    (Story) => (
      <div style={{ width: 'min(380px, 100vw)' }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AttentionRow>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Needs: Story = {};
export const News: Story = {
  args: { entry: { ...meta.args.entry, news: true }, onRead: () => {} },
};
export const History: Story = { args: { history: true } };
export const Muted: Story = { args: { muted: true } };
export const RowActions: Story = {
  ...News,
  play: async ({ canvas }) => {
    canvas.getByRole('button', { name: 'Row actions' }).focus();
  },
};
export const Phone: Story = { ...News, globals: { viewport: { value: 'networkPhone' } } };
