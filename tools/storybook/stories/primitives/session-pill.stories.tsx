import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn, userEvent } from 'storybook/test';
import { SessionPill } from '../../../../packages/client/sessions/session-pill';
import type { RequestView } from '../../../../packages/workspace/conduit-mcp/request-types';
import { demoActiveSessionId, LONG_TEXT } from '../../fixtures/base';

const review: RequestView = {
  id: 'navigation-review',
  origin: 'demo-machine',
  source: 'agent',
  kind: 'review',
  requester: 'alex',
  session: demoActiveSessionId,
  space: null,
  lead: null,
  machine: 'demo-machine',
  title: 'Review the navigation changes',
  body: 'Check the sidebar labels and keyboard order.',
  options: [],
  multi: false,
  draft: null,
  thread: null,
  messageId: null,
  blocked: null,
  priority: 'normal',
  createdAt: '2026-01-15T09:45:00Z',
  expiresAt: null,
  default: null,
  contentKey: 'navigation-review',
  state: 'open',
  endedAt: null,
  answer: null,
  withdrawnBy: null,
  withdrawReason: null,
  supersededBy: null,
  deliveredAt: null,
  permission: null,
  waiting: false,
  waitingUntil: null,
};

const meta = {
  title: 'Primitives/SessionPill',
  component: SessionPill,
  parameters: { layout: 'centered' },

  args: {
    sessionId: demoActiveSessionId,
    requests: [review],
    now: Date.parse('2026-01-15T10:00:00Z'),
    onOpen: fn(),
  },
} satisfies Meta<typeof SessionPill>;

export default meta;

type Story = StoryObj<typeof meta>;

const waiting: RequestView = {
  ...review,
  id: 'navigation-question',
  kind: 'text',
  title: 'Which label should this tab use?',
  body: 'The tab can use the shorter project name or the full workspace title.',
  contentKey: 'navigation-question',
  waiting: true,
  waitingUntil: '2026-01-15T10:01:30Z',
};

export const Empty: Story = { args: { requests: [] } };
export const OneRequest: Story = {};
export const Waiting: Story = { args: { requests: [waiting] } };
export const Multiple: Story = { args: { requests: [review, waiting] } };
export const OpenMenu: Story = {
  ...Multiple,
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button'));
  },
};
export const LongTitle: Story = {
  ...OpenMenu,
  args: { requests: [review, { ...waiting, title: LONG_TEXT }] },
};
