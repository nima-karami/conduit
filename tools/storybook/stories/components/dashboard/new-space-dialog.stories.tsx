import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen } from 'storybook/test';
import { NewSpaceDialog } from '../../../../../packages/client/dashboard/agents/new-space';
import { createFakeNetwork } from '../../../../../packages/client/dashboard/network.fake';
import { NetworkStage } from '../../../fixtures/dashboard';

const meta = {
  title: 'Components/Dashboard/NewSpaceDialog',
  component: NewSpaceDialog,
  parameters: { layout: 'fullscreen' },
  args: { onMade: fn(), onClose: fn() },
  render: (args) => (
    <NetworkStage network={createFakeNetwork()}>
      <NewSpaceDialog {...args} />
    </NetworkStage>
  ),
} satisfies Meta<typeof NewSpaceDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = {};
export const Filled: Story = {
  play: async ({ userEvent }) => {
    await userEvent.type(await screen.findByLabelText('Name'), 'docs');
    await userEvent.click(screen.getByRole('checkbox', { name: /Docs site/ }));
    await expect(screen.getByRole('button', { name: 'Create' })).toBeEnabled();
  },
};
export const Failed: Story = {
  play: async ({ userEvent }) => {
    await userEvent.type(await screen.findByLabelText('Name'), 'docs{Enter}');
    await expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t create the space');
  },
};
