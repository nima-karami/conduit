import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { TerminalPane } from '../../../webview/components/terminal-pane';
import { demoActiveSessionId, demoHome } from '../../fixtures/base';

const meta = {
  title: 'Components/Agents/TerminalPane',
  component: TerminalPane,
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div className="termwrap" style={{ height: '100vh' }}>
        <Story />
      </div>
    ),
  ],
  args: {
    sessionId: demoActiveSessionId,
    agentId: 'codex',
    cwd: demoHome,
    rootsSig: demoHome,
    visible: true,
    serverState: { state: 'connected' },
    onOpenFile: fn(),
    onRevealFolder: fn(),
  },
} satisfies Meta<typeof TerminalPane>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Running: Story = {};
export const Connecting: Story = { args: { serverState: { state: 'connecting' } } };
export const Reconnecting: Story = { args: { serverState: { state: 'reconnecting' } } };
