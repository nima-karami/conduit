import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, screen, waitFor } from 'storybook/test';
import { SpacePage } from '../../../../../packages/client/dashboard/agents/space-page';
import {
  createFakeNetwork,
  demoDirectory,
  SPACES,
} from '../../../../../packages/client/dashboard/network.fake';
import { DashboardStage } from '../../../fixtures/dashboard';

const shop = { view: 'dashboard', section: 'agents', space: SPACES.shop } as const;
const stage = (options?: Parameters<typeof createFakeNetwork>[0]) => () => (
  <DashboardStage network={createFakeNetwork(options)} at={shop} />
);

const meta = {
  title: 'Components/Dashboard/SpacePage',
  component: SpacePage,
  parameters: { layout: 'fullscreen' },
  render: stage(),
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const Shared: Story = {};
export const FilterOpen: Story = {
  play: async ({ canvas, userEvent }) => {
    await canvas.findByText('code-review');
    await userEvent.click(await canvas.findByRole('button', { name: 'Filter' }));
    for (const name of ['Workstation', 'Mac'])
      await userEvent.click(await screen.findByRole('menuitemcheckbox', { name }));
    await waitFor(() => expect(screen.getByText('Library type')).toBeVisible());
  },
};
export const NoAgents: Story = {
  render: stage({ directory: { ...demoDirectory, sessions: [] } }),
};
export const LibraryUnreachable: Story = {
  render: stage({ cloud: () => ({ ok: false, error: 'timeout' }) }),
};
export const Gone: Story = {
  render: stage({ directory: { ...demoDirectory, spaces: [] } }),
};
