import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { NewSessionAgent } from '../../../../../packages/client/new-session/new-session-agent';
import { demoAgents } from '../../../fixtures/base';

const meta = {
  title: 'Components/Agents/NewSessionAgent',
  component: NewSessionAgent,
  parameters: { layout: 'centered' },

  args: {
    agents: demoAgents,
    launchers: [],
    ranking: { row: demoAgents.slice(0, 2).map((a) => a.id), more: [] },
    selectedId: demoAgents[0].id,
    customCount: 0,
    onPick: fn(),
  },
} satisfies Meta<typeof NewSessionAgent>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Launchers: Story = {};
export const Open: Story = {
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Agent' }));
    const preview = within(canvasElement.ownerDocument.body);
    const menu = await preview.findByRole('menu', { name: 'Agent' });
    await waitFor(() => expect(menu).toBeVisible());
  },
};
export const NoneFound: Story = { args: { agents: [], ranking: { row: [], more: [] } } };

export const CustomCommand: Story = {
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Agent' }));
    const preview = within(canvasElement.ownerDocument.body);
    await userEvent.click(await preview.findByRole('menuitem', { name: /Custom command/ }));
    await expect(await preview.findByRole('textbox', { name: 'Command' })).toBeVisible();
  },
};
