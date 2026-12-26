import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ComponentProps } from 'react';
import { expect, fn, userEvent } from 'storybook/test';
import { MessageCompose } from '../../../../../packages/client/messages/message-compose';
import { useConduitMcp } from '../../../../../packages/client/messages/use-conduit-mcp';
import { LONG_TEXT } from '../../../fixtures/base';
import { messagesHost } from '../../../fixtures/messages';
import { orchardThread } from '../../../fixtures/screens-work';

const meta = {
  title: 'Components/Messages/MessageCompose',
  component: MessageCompose,
  parameters: { layout: 'fullscreen', host: messagesHost() },
  render: function Example(args) {
    return <MessageCompose {...args} api={useConduitMcp()} />;
  },
  args: {
    targets: [{ handle: 'orchard-1', label: 'Catalogue reviewer', group: 'Compass' }],
    replyTo: null,
    onDone: fn(),
  },
} satisfies Meta<typeof MessageCompose>;
export default meta;
type Story = StoryObj<Partial<Omit<ComponentProps<typeof MessageCompose>, 'api'>>>;

export const EmptyDraft: Story = {};
export const Reply: Story = {
  args: { replyTo: { threadId: orchardThread.threadId, to: ['orchard-1'] } },
};
export const NoRecipients: Story = { args: { targets: [] } };
export const LongDraft: Story = {
  args: { initialRecipient: 'orchard-1' },
  play: async ({ canvas }) => {
    const body = await canvas.findByRole('textbox', { name: 'Message' });
    body.focus();
    await userEvent.paste(LONG_TEXT);
    await expect(body).toHaveValue(LONG_TEXT);
  },
};
