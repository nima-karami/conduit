import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ComponentProps } from 'react';
import { fn } from 'storybook/test';
import { AttachmentViewModal } from '../../../../../packages/client/components/attachment-view-modal';
import { useConduitMcp } from '../../../../../packages/client/messages/use-conduit-mcp';
import { catalogueAttachment, messagesHost } from '../../../fixtures/messages';

const meta = {
  title: 'Components/Messages/AttachmentViewModal',
  component: AttachmentViewModal,
  parameters: { layout: 'fullscreen', host: messagesHost() },
  render: function Example(args) {
    return <AttachmentViewModal {...args} api={useConduitMcp()} />;
  },
  args: { messageId: 'catalogue-ready', attachment: catalogueAttachment, onClose: fn() },
} satisfies Meta<typeof AttachmentViewModal>;
export default meta;
type Story = StoryObj<Partial<Omit<ComponentProps<typeof AttachmentViewModal>, 'api'>>>;

export const TextAttachment: Story = {};
export const Loading: Story = { parameters: { host: messagesHost('populated', 'loading') } };
export const Missing: Story = { parameters: { host: messagesHost('populated', 'missing') } };
