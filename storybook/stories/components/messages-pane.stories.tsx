import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ComponentProps } from 'react';
import { fn } from 'storybook/test';
import { MessagesPane } from '../../../webview/components/messages-pane';
import { useConduitMcp } from '../../../webview/use-conduit-mcp';
import { demoSessions } from '../../fixtures/base';
import { messagesHost } from '../../fixtures/messages';
import { orchardThread } from '../../fixtures/screens-work';

const meta = {
  title: 'Components/Messages/MessagesPane',
  component: MessagesPane,
  parameters: { layout: 'fullscreen', host: messagesHost() },
  render: function Example(args) {
    return <MessagesPane {...args} api={useConduitMcp()} />;
  },
  args: {
    sessions: demoSessions,
    filterHandle: null,
    onFilterHandleChange: fn(),
    onOpenSettings: fn(),
    initialThreadId: null,
    selection: { kind: 'all' },
    spaceName: null,
    selectedAgentHandle: null,
  },
} satisfies Meta<typeof MessagesPane>;
export default meta;
type Story = StoryObj<Partial<Omit<ComponentProps<typeof MessagesPane>, 'api'>>>;

export const Populated: Story = {};
export const Empty: Story = { parameters: { host: messagesHost('empty') } };
export const Loading: Story = { parameters: { host: messagesHost('loading') } };
export const StoreError: Story = { parameters: { host: messagesHost('error') } };
export const MessagingDisabled: Story = { parameters: { host: messagesHost('disabled') } };
export const ThreadOpen: Story = { args: { initialThreadId: orchardThread.threadId } };
