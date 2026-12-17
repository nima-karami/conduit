import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { sessionAgentLabel } from '../../../src/agent-label';
import { LinkedSessions } from '../../../webview/components/board-card-links';
import { demoAgents, demoSessions, LONG_TEXT } from '../../fixtures/base';

const meta = {
  title: 'Components/Plans/Linked sessions',
  component: LinkedSessions,
  args: {
    sessions: demoSessions,
    agentLabel: (session) => sessionAgentLabel(demoAgents, session),
    onActivate: fn(),
  },
  decorators: [
    (Story) => (
      <div style={{ width: 300 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof LinkedSessions>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Populated: Story = {};
export const Empty: Story = { args: { sessions: [] } };
export const LongText: Story = {
  args: { sessions: demoSessions.slice(0, 1).map((session) => ({ ...session, name: LONG_TEXT })) },
};
export const KeyboardFocus: Story = {
  play: async ({ canvas }) => {
    await userEvent.tab();
    await expect(canvas.getAllByRole('button')[0]).toHaveFocus();
  },
};

export const UntitledSession: Story = {
  args: { sessions: demoSessions.slice(0, 1).map((session) => ({ ...session, name: ' ' })) },
};
