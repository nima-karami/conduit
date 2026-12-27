import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen } from 'storybook/test';
import { SpaceMenu } from '../../../../../packages/client/dashboard/agents/agent-groups';
import {
  createFakeNetwork,
  demoDirectory,
} from '../../../../../packages/client/dashboard/network.fake';
import { NetworkStage } from '../../../fixtures/dashboard';
import '../../../../../packages/client/dashboard/agents/agents.css';

const meta = {
  title: 'Components/Dashboard/SpaceMenu',
  component: SpaceMenu,
  args: {
    space: demoDirectory.spaces[0],
    actions: {
      open: fn(),
      menu: fn(),
      canMove: () => true,
      canPlace: () => false,
      canDrop: () => false,
      drop: fn(),
      drag: fn(),
      renaming: null,
      menuOn: null,
      renamed: fn(),
      dragged: null,
      move: fn(),
      spaceMenu: () => [{ label: 'Rename', onClick: fn() }],
      overlays: null,
    },
  },
  render: (args) => (
    <NetworkStage network={createFakeNetwork()}>
      <SpaceMenu {...args} />
    </NetworkStage>
  ),
} satisfies Meta<typeof SpaceMenu>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Open: Story = {
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: new RegExp(args.space.name) }));
    await expect(await screen.findByRole('menuitem', { name: 'Rename' })).toBeVisible();
  },
};
