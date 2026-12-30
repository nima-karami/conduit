import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ComponentProps } from 'react';
import { fn, userEvent, within } from 'storybook/test';
import { MessagesPane } from '../../../../../packages/client/messages/messages-pane';
import { useConduitMcp } from '../../../../../packages/client/messages/use-conduit-mcp';
import { demoSessions } from '../../../fixtures/base';
import { messagesHost } from '../../../fixtures/messages';
import { orchardThread } from '../../../fixtures/screens-work';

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
export const FilteredEmpty: Story = {
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Filter messages' }));
    const menu = within(canvasElement.ownerDocument.body);
    await userEvent.click(await menu.findByRole('menuitemcheckbox', { name: 'Urgent (0)' }));
  },
};
export const Loading: Story = { parameters: { host: messagesHost('loading') } };
export const StoreError: Story = { parameters: { host: messagesHost('error') } };
export const MessagingDisabled: Story = { parameters: { host: messagesHost('disabled') } };
export const ThreadOpen: Story = { args: { initialThreadId: orchardThread.threadId } };
export const DeliveryPending: Story = {
  args: {
    mailReceipts: [
      {
        id: 'waiting',
        to: 'orchard-1',
        agent: 'orchard-1',
        machine: 'Second computer',
        state: 'waiting',
        parts: [],
      },
      {
        id: 'refused',
        to: 'orchard-2',
        parts: [],
        agent: 'orchard-2',
        machine: 'Second computer',
        state: 'undelivered',
        text: 'Count the Honeycrisp again.',
      },
    ],
    dismissMailReceipt: fn(),
  },
};
