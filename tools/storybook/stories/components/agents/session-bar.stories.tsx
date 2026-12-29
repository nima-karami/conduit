import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn } from 'storybook/test';
import { SessionBar } from '../../../../../packages/client/sessions/session-bar';
import { demoSessions, LONG_TEXT } from '../../../fixtures/base';

const meta = {
  title: 'Components/Agents/SessionBar',
  component: SessionBar,
  parameters: { layout: 'fullscreen' },

  args: {
    sessionId: demoSessions[0].id,
    name: demoSessions[0].name,
    visible: true,
    onSessionMenu: fn(),
    onPermissions: fn(),
    onOpen: fn(),
    onScheduleMenu: fn(),
  },
} satisfies Meta<typeof SessionBar>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
const armed = {
  id: 'later',
  sessionId: demoSessions[0].id,
  message: 'Run the tests again',
  kind: 'once',
  nextAt: Date.parse('2026-01-15T10:42:00Z'),
  maxRepeats: 1,
  firedCount: 0,
  state: 'armed',
  origin: 'manual',
  createdAt: Date.parse('2026-01-15T10:00:00Z'),
};
/** The notice is there only while a message waits to be sent. */
export const TimedMessageArmed: Story = {
  parameters: {
    host: { messages: [{ type: 'timer:state', offer: null, schedules: [armed] }] },
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('button', { name: /^Timed message — / })).toBeVisible();
  },
};
export const LongNameAndRole: Story = { args: { name: LONG_TEXT, role: 'Catalogue reviewer' } };
export const Renaming: Story = { args: { namingStatus: 'Naming this session…' } };
export const AutoResumeOn: Story = { args: { autoResume: { on: true, set: fn() } } };
