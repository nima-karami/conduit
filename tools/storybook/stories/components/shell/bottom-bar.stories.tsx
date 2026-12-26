import type { Meta, StoryObj } from '@storybook/react-vite';
import { BottomBar } from '../../../../../packages/client/shell/bottom-bar';

const meta = {
  title: 'Components/Shell/BottomBar',
  component: BottomBar,
  parameters: { layout: 'fullscreen' },
  args: { machine: 'Build bench', connection: 'Online', branch: 'main', worktree: 'catalogue' },
} satisfies Meta<typeof BottomBar>;
export default meta;
type Story = StoryObj<typeof meta>;

export const OnAnotherMachine: Story = {};
export const Offline: Story = { args: { connection: 'Offline' } };
export const ThisMachine: Story = {
  args: { machine: undefined, connection: undefined, worktree: undefined },
};
