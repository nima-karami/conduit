import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { SessionBar } from '../../../webview/components/session-bar';
import { IconTerminal } from '../../../webview/icons';
import { demoSessions, LONG_TEXT } from '../../fixtures/base';

const meta = {
  title: 'Components/Agents/SessionBar',
  component: SessionBar,
  parameters: { layout: 'fullscreen' },

  args: {
    sessionId: demoSessions[0].id,
    name: demoSessions[0].name,
    visible: true,
    icon: <IconTerminal size={14} />,
    onSessionMenu: fn(),
    onPermissions: fn(),
    onOpen: fn(),
    onScheduleMenu: fn(),
  },
} satisfies Meta<typeof SessionBar>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const LongNameAndRole: Story = { args: { name: LONG_TEXT, role: 'Catalogue reviewer' } };
export const Renaming: Story = { args: { namingStatus: 'Naming this session…' } };
export const AutoResumeOn: Story = { args: { autoResume: { on: true, set: fn() } } };
