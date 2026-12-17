import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn, userEvent } from 'storybook/test';
import { NewSessionLaunchRow } from '../../../webview/components/new-session-launch-row';
import { demoAgents } from '../../fixtures/base';

const meta = {
  title: 'Components/Agents/NewSessionLaunchRow',
  component: NewSessionLaunchRow,
  parameters: { layout: 'centered' },

  args: {
    agents: demoAgents,
    launchers: [],
    ranking: { row: demoAgents.slice(0, 2).map((a) => a.id), more: [] },
    selectedId: demoAgents[0].id,
    customCount: 0,
    onPick: fn(),
  },
} satisfies Meta<typeof NewSessionLaunchRow>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Launchers: Story = {};
export const More: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: /More/ }));
  },
};
export const SelectedExtra: Story = {
  args: { selectedId: demoAgents[2].id, extraPillId: demoAgents[2].id },
};
