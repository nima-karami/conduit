import type { Meta, StoryObj } from '@storybook/react-vite';
import { useEffect } from 'react';
import { requestPopup } from '../../../../../packages/client/requests/request-open';
import { RequestPopup } from '../../../../../packages/client/requests/request-popup';
import { demoSessions } from '../../../fixtures/base';
import { messagesHost } from '../../../fixtures/messages';
import { orchardRequest } from '../../../fixtures/screens-work';

const meta = {
  title: 'Components/Messages/RequestPopup',
  component: RequestPopup,
  parameters: { layout: 'fullscreen' },
  render: function PopupExample(args) {
    useEffect(() => {
      requestPopup.open(orchardRequest.id);
      return () => requestPopup.close();
    }, []);
    return <RequestPopup {...args} />;
  },
  args: { sessions: demoSessions },
} satisfies Meta<typeof RequestPopup>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Open: Story = { parameters: { host: messagesHost() } };
export const Withdrawn: Story = { parameters: { host: messagesHost('ended') } };
