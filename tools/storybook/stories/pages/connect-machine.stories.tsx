import type { Meta, StoryObj } from '@storybook/react-vite';
import { ConnectPage } from '../../../../packages/client/pages/connect';
import { withAnswers } from '../../fixtures/entry';

const meta = {
  title: 'Pages/ConnectMachine',
  component: ConnectPage,
  parameters: { layout: 'fullscreen' },
  args: { code: 'KDRT-7PWN' },
} satisfies Meta<typeof ConnectPage>;
export default meta;
type Story = StoryObj<typeof meta>;

export const AnotherNetwork: Story = {
  render: (args) =>
    withAnswers(<ConnectPage {...args} />, {
      'GET join/:code': {
        name: 'Build server',
        system: 'linux',
        startedAt: Date.now() - 61_000,
        expiresAt: 0,
        from: { address: '203.0.113.9', same: false },
      },
    }),
};
