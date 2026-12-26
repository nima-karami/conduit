import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect } from 'storybook/test';
import { NewAgentIn } from '../../../../../packages/client/dashboard/agents/agent-groups';
import {
  createFakeNetwork,
  demoDirectory,
} from '../../../../../packages/client/dashboard/network.fake';
import { NetworkStage } from '../../../fixtures/dashboard';

const [shop] = demoDirectory.spaces;
const network = createFakeNetwork();

const meta = {
  title: 'Components/Dashboard/NewAgentIn',
  component: NewAgentIn,
  args: { space: shop },
  decorators: [
    (Story) => (
      <NetworkStage network={network}>
        <Story />
      </NetworkStage>
    ),
  ],
} satisfies Meta<typeof NewAgentIn>;
export default meta;

export const InASpace: StoryObj<typeof meta> = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'New agent in shop' }));
    await expect(network.asked.at(-1)).toEqual(['newAgent', { space: shop.id }]);
  },
};
