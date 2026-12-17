import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import type { RequestTemplateProps } from '../../../webview/components/request-template';
import { RequestTemplate } from '../../../webview/components/request-template';
import { LONG_TEXT } from '../../fixtures/base';
import { endedRequest, linkedRequest, messageClock } from '../../fixtures/messages';
import { orchardRequest } from '../../fixtures/screens-work';

const meta = {
  title: 'Components/Messages/RequestTemplate',
  component: RequestTemplate,
  parameters: { layout: 'centered' },

  args: {
    request: orchardRequest,
    sessionName: 'Catalogue reviewer',
    mode: 'popup',
    moreCount: 0,
    now: messageClock,
    onSend: fn<RequestTemplateProps['onSend']>(async () => ({
      ok: false,
      reason: 'already_ended',
      message: 'This request has already ended.',
      request: endedRequest,
    })),
    onNext: fn(),
    onOpenAsTab: fn(),
    onOpenTerminal: fn(),
    onClose: fn(),
  },
} satisfies Meta<typeof RequestTemplate>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Confirmation: Story = {};
export const StaleLinkedRequest: Story = { args: { request: linkedRequest } };
export const Withdrawn: Story = { args: { request: endedRequest } };
export const LongTab: Story = {
  args: { mode: 'tab', request: { ...orchardRequest, body: LONG_TEXT }, moreCount: 2 },
};
