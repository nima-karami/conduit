import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { RequestTab } from '../../../../../packages/client/requests/request-tab';
import { messagesHost } from '../../../fixtures/messages';
import { orchardRequest } from '../../../fixtures/screens-work';

const meta = {
  title: 'Components/Messages/RequestTab',
  component: RequestTab,
  parameters: { layout: 'fullscreen' },

  args: { requestId: orchardRequest.id, sessionName: 'Catalogue reviewer', onTitle: fn() },
} satisfies Meta<typeof RequestTab>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Open: Story = { parameters: { host: messagesHost() } };
export const Withdrawn: Story = { parameters: { host: messagesHost('ended') } };
export const Gone: Story = { parameters: { host: messagesHost('empty') } };
