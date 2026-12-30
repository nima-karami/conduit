import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { createFakeNetwork } from '../../../../../packages/client/dashboard/network.fake';
import { SearchBar } from '../../../../../packages/client/navigation/search-bar';
import { NetworkStoreContext } from '../../../../../packages/client/shell/seams';

const meta = {
  title: 'Components/Shell/Search bar',
  component: SearchBar,
  decorators: [
    (Story) => (
      <NetworkStoreContext value={createFakeNetwork().store}>
        <Story />
      </NetworkStoreContext>
    ),
  ],
  args: {
    items: [{ id: 'catalogue', title: 'docs/catalogue.md', group: 'Files', run: fn() }],
    search: { openFile: fn(), openTerminal: fn(), openInFiles: fn() },
    onClose: fn(),
  },
} satisfies Meta<typeof SearchBar>;
export default meta;

export const WithTheMachinesOfTheNetwork: StoryObj<typeof meta> = {
  args: { initialQuery: '~' },
};
