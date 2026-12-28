import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor } from 'storybook/test';
import type { RequestTemplateProps } from '../../../../../packages/client/requests/request-template';
import { RequestTemplate } from '../../../../../packages/client/requests/request-template';
import { LONG_TEXT } from '../../../fixtures/base';
import {
  endedRequest,
  linkedRequest,
  maybeNotDelivered,
  messageClock,
} from '../../../fixtures/messages';
import { orchardRequest } from '../../../fixtures/screens-work';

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

export const PersonLeft: Story = {
  args: {
    sessionName: '',
    request: {
      ...orchardRequest,
      id: 'person-left',
      source: 'scheduler',
      requester: 'conduit',
      session: null,
      kind: 'choose',
      title: 'Sam left the network',
      body: 'home',
      options: [{ label: 'Keep' }, { label: 'Stop' }],
      multi: false,
      waiting: false,
      waitingUntil: null,
    },
  },
};

export const MaybeNotDelivered: Story = { args: { request: maybeNotDelivered } };

const reviewDraft = {
  ...orchardRequest,
  kind: 'review',
  draft: 'Publish the inventory after reconciling the totals.',
} as const;

export const ReviewDraft: Story = {
  args: { mode: 'tab', request: reviewDraft },
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelector('.reqtpl-draft__gutter')).toBeVisible());
  },
};

export const DraftChanges: Story = {
  args: ReviewDraft.args,
  play: async ({ canvas }) => {
    const draft = await canvas.findByDisplayValue(reviewDraft.draft);
    await userEvent.type(draft, ' Include the packing report.');
    await userEvent.click(await canvas.findByRole('tab', { name: 'Changes' }));
    await expect(await canvas.findByText('1 line changed')).toBeVisible();
  },
};
