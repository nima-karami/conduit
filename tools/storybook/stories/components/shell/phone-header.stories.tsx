import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { PhoneHeader } from '../../../../../packages/client/shell/dashboard-header';
import {
  NavigationContext,
  NetworkStoreContext,
  type SectionHeader,
} from '../../../../../packages/client/shell/seams';
// The header's look ships with the frame around it.
import '../../../../../packages/client/shell/dashboard-frame.css';
import { demoNetworkStore, demoPeople } from '../../../fixtures/network';

const header: SectionHeader = {
  title: 'shop',
  search: { text: 'pay', change: fn() },
  people: demoPeople.map(({ id }) => id),
  share: fn(),
  actions: [{ label: 'Invite', run: fn() }],
  menu: [{ label: 'Rename', onClick: fn() }],
  add: { label: 'New agent', run: fn() },
};
const store = demoNetworkStore();
const meta = {
  title: 'Components/Shell/PhoneHeader',
  component: PhoneHeader,
  parameters: { layout: 'fullscreen' },
  args: {
    header,
    section: 'Agents',
    back: fn(),
    tools: { needsYou: null, you: null },
  },
  decorators: [
    (Story) => (
      <NetworkStoreContext value={store}>
        <div className="dash" data-size="phone">
          <Story />
        </div>
      </NetworkStoreContext>
    ),
  ],
} satisfies Meta<typeof PhoneHeader>;
export default meta;
type Story = StoryObj<typeof meta>;

export const APageInside: Story = {};
export const Tabs: Story = {
  args: {
    back: undefined,
    header: {
      title: 'People',
      tabs: {
        selected: 'people',
        items: [
          { id: 'people', label: 'People', place: { view: 'dashboard', section: 'people' } },
          {
            id: 'roles',
            label: 'Roles',
            place: { view: 'dashboard', section: 'people', page: 'roles' },
          },
        ],
      },
    },
    section: 'People',
  },
  decorators: [
    (Story) => (
      <NavigationContext
        value={{
          place: { view: 'dashboard', section: 'people' },
          go: fn(),
          back: fn(),
          forward: fn(),
        }}
      >
        <Story />
      </NavigationContext>
    ),
  ],
};
