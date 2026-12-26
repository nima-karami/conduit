import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { DashboardHeader } from '../../../../../packages/client/shell/dashboard-header';
import {
  NetworkStoreContext,
  type SectionHeader,
} from '../../../../../packages/client/shell/seams';
import { demoNetworkStore, demoPeople } from '../../../fixtures/network';

const header: SectionHeader = {
  title: 'shop',
  search: { text: 'pay', change: fn() },
  people: demoPeople.map(({ id }) => id),
  share: fn(),
  actions: [{ label: 'Invite', run: fn() }],
  menu: [{ label: 'Rename', onClick: fn() }],
  add: { label: 'New agent', quiet: true, run: fn() },
};
const store = demoNetworkStore();
const meta = {
  title: 'Components/Shell/DashboardHeader',
  component: DashboardHeader,
  parameters: { layout: 'fullscreen' },
  args: { header, start: null },
  decorators: [
    (Story) => (
      <NetworkStoreContext value={store}>
        <Story />
      </NetworkStoreContext>
    ),
  ],
} satisfies Meta<typeof DashboardHeader>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Everything: Story = {};
