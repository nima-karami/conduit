import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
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
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /More/ }));
    const preview = within(canvasElement.ownerDocument.body);
    const menu = await preview.findByRole('menu', { name: 'More launchers' });
    await waitFor(() => expect(menu).toBeVisible());
  },
};
export const SelectedExtra: Story = {
  args: { selectedId: demoAgents[2].id, extraPillId: demoAgents[2].id },
};

export const CustomCommand: Story = {
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /More/ }));
    const preview = within(canvasElement.ownerDocument.body);
    await userEvent.click(await preview.findByRole('menuitem', { name: /Custom command/ }));
    await expect(await preview.findByRole('textbox', { name: 'Command' })).toBeVisible();
  },
};
