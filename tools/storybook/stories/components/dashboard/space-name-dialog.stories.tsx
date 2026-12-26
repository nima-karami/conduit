import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen } from 'storybook/test';
import { SpaceNameDialog } from '../../../../../packages/client/dashboard/agents/new-space';
import {
  createFakeNetwork,
  demoDirectory,
} from '../../../../../packages/client/dashboard/network.fake';
import { NetworkStage } from '../../../fixtures/dashboard';

const meta = {
  title: 'Components/Dashboard/SpaceNameDialog',
  component: SpaceNameDialog,
  parameters: { layout: 'fullscreen' },
  args: { space: demoDirectory.spaces[0], onClose: fn() },
  render: (args) => (
    <NetworkStage network={createFakeNetwork()}>
      <SpaceNameDialog {...args} />
    </NetworkStage>
  ),
} satisfies Meta<typeof SpaceNameDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Rename: Story = {};
export const Failed: Story = {
  play: async ({ userEvent }) => {
    await userEvent.type(await screen.findByLabelText('Name'), 's{Enter}');
    await expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t rename shop');
  },
};
