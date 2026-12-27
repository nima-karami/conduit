import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, screen, userEvent } from 'storybook/test';
import { LiveSessionPill } from '../../../../../packages/client/sessions/session-pill';
import type { RequestView } from '../../../../../packages/workspace/conduit-mcp/request-types';
import { demoActiveSessionId } from '../../../fixtures/base';
import { orchardRequest, workMcpState } from '../../../fixtures/screens-work';
import type { StoryHostSpec } from '../../../host/story-host';

function requestHost(open: RequestView[]): StoryHostSpec {
  return {
    messages: [
      {
        type: 'mcp:state',
        state: { ...workMcpState, requests: { ...workMcpState.requests, open } },
      },
    ],
  };
}
const meta = {
  title: 'Components/Agents/LiveSessionPill',
  component: LiveSessionPill,
  parameters: { layout: 'centered' },

  args: { sessionId: demoActiveSessionId },
} satisfies Meta<typeof LiveSessionPill>;
export default meta;
type Story = StoryObj<typeof meta>;

export const NoRequests: Story = {};
export const OneRequest: Story = { parameters: { host: requestHost([orchardRequest]) } };
export const Waiting: Story = {
  parameters: {
    host: requestHost([{ ...orchardRequest, waiting: true, waitingUntil: '2026-01-15T10:03:00Z' }]),
  },
};
export const Multiple: Story = {
  parameters: {
    host: requestHost([
      orchardRequest,
      { ...orchardRequest, id: 'confirm-packing-report', title: 'Confirm packing report' },
    ]),
  },
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /2 requests$/ }));
    await expect(
      await screen.findByRole('menu', { name: 'Requests from this session' }),
    ).toBeVisible();
  },
};
