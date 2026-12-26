import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { LiveMark } from '../../../../../packages/client/agent-marks/live-mark';
import { CommandPalette } from '../../../../../packages/client/navigation/command-palette';
import { LONG_TEXT } from '../../../fixtures/base';

const catalogue = {
  id: 'catalogue',
  title: 'docs/catalogue.md',
  titleIsPath: true,
  group: 'Files',
  run: fn(),
};
const meta = {
  title: 'Components/Shell/Command palette',
  component: CommandPalette,
  args: {
    items: [
      catalogue,
      {
        id: 'preview',
        title: 'Preview orchard catalogue',
        group: 'Sessions',
        current: true,
        icon: <LiveMark icon={{ type: 'kind', kind: 'claude' }} state="working" size={18} />,
        run: fn(),
      },
    ],
    recentItems: [catalogue],
    commandItems: [
      { id: 'settings', title: 'Open settings', group: 'Commands', combo: 'Ctrl + ,', run: fn() },
    ],
    placeholder: 'Search files and sessions',
    onClose: fn(),
  },
} satisfies Meta<typeof CommandPalette>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Recent: Story = {};
export const HungFromAppBar: Story = {
  decorators: [
    (Story) => (
      <>
        <header className="topbar" />
        <Story />
      </>
    ),
  ],
};
export const Matches: Story = { args: { initialQuery: 'catalogue' } };
export const Commands: Story = { args: { initialQuery: '> settings' } };
export const NoResults: Story = { args: { initialQuery: 'unmapped meadow' } };
export const LongTitle: Story = {
  args: {
    items: [{ ...catalogue, title: LONG_TEXT, titleIsPath: false }],
    initialQuery: 'design review',
  },
};
export const KeyboardNavigation: Story = {
  ...Matches,
  play: async ({ canvasElement }) => {
    const input = canvasElement.ownerDocument.body.querySelector('input');
    await expect(input).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}');
  },
};

export const NoHistory: Story = { args: { recentItems: [] } };
export const KeywordMatch: Story = {
  args: {
    initialQuery: '> preferences',
    commandItems: [
      {
        id: 'settings',
        title: 'Open settings',
        group: 'Commands',
        keywords: ['preferences'],
        run: fn(),
      },
    ],
  },
};
