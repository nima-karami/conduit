import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { libraryTabs } from '../../../../../packages/client/dashboard/library/pages';
import { HeaderTabs } from '../../../../../packages/client/shell/header-tabs';
import { NavigationContext } from '../../../../../packages/client/shell/seams';

const meta = {
  title: 'Components/Shell/HeaderTabs',
  component: HeaderTabs,
  args: { label: 'Library', tabs: { selected: 'files', items: libraryTabs } },
  decorators: [
    (Story) => (
      <NavigationContext
        value={{
          place: { view: 'dashboard', section: 'library' },
          go: fn(),
          back: fn(),
          forward: fn(),
        }}
      >
        <Story />
      </NavigationContext>
    ),
  ],
} satisfies Meta<typeof HeaderTabs>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
