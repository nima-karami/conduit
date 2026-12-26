import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { AgentControl } from '../../../../../packages/client/sessions/agent-control';
import { SessionBar } from '../../../../../packages/client/sessions/session-bar';
import { demoSessions } from '../../../fixtures/base';

const NAMES: Record<string, string> = { sam: 'Sam', me: 'Nima' };
const IDLE = { person: null, you: false, asked: [], waiting: null, missed: 0, kept: 0 };

const meta = {
  title: 'Components/Agents/AgentControl',
  component: AgentControl,
  parameters: { layout: 'fullscreen' },
  args: {
    state: { ...IDLE, person: 'sam' },
    me: 'me',
    personOf: (id) => ({ id, name: NAMES[id] }),
    mayTake: true,
    onTake: fn(),
    onRelease: fn(),
    onAnswer: fn(),
    onKept: fn(),
  },
  render: (args) => (
    <div style={{ minHeight: 120 }}>
      <SessionBar
        sessionId={demoSessions[0].id}
        name={demoSessions[0].name}
        visible
        control={<AgentControl {...args} />}
        onSessionMenu={fn()}
        onPermissions={fn()}
        onOpen={fn()}
        onScheduleMenu={fn()}
      />
    </div>
  ),
} satisfies Meta<typeof AgentControl>;
export default meta;
type Story = StoryObj<typeof meta>;

export const SomeoneElse: Story = {};
export const Nobody: Story = { args: { state: IDLE } };
export const ViewOnly: Story = { args: { mayTake: false } };
export const Waiting: Story = {
  args: { state: { ...IDLE, person: 'sam', waiting: Date.now() + 30_000 } },
};
export const Asked: Story = {
  args: {
    state: {
      ...IDLE,
      person: 'me',
      you: true,
      asked: [{ person: 'sam', until: Date.now() + 30_000 }],
    },
  },
};
