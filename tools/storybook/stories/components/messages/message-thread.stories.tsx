import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ComponentProps } from 'react';
import { fn } from 'storybook/test';
import { MessageThread } from '../../../../../packages/client/messages/message-thread';
import { useConduitMcp } from '../../../../../packages/client/messages/use-conduit-mcp';
import { messagesHost } from '../../../fixtures/messages';
import { orchardThread } from '../../../fixtures/screens-work';

const meta = {
  title: 'Components/Messages/MessageThread',
  component: MessageThread,
  parameters: { layout: 'fullscreen', host: messagesHost() },
  render: function Example(args) {
    return <MessageThread {...args} api={useConduitMcp()} />;
  },
  args: {
    threadId: orchardThread.threadId,
    onReply: fn(),
    nameOf: (handle: string) => (handle === 'orchard-1' ? 'Catalogue reviewer' : handle),
  },
} satisfies Meta<typeof MessageThread>;
export default meta;
type Story = StoryObj<Partial<Omit<ComponentProps<typeof MessageThread>, 'api'>>>;

export const Populated: Story = {};
export const Loading: Story = { parameters: { host: messagesHost('loading') } };
export const NotFound: Story = { parameters: { host: messagesHost('empty') } };
