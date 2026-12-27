import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { FolderBar } from '../../../../../packages/client/files/folder-bar';
import { LONG_TEXT } from '../../../fixtures/base';
import { shellFolders } from '../../../fixtures/shell';

const section = shellFolders[0];
const meta = {
  title: 'Components/Shell/Folder bar',
  component: FolderBar,
  decorators: [
    (Story) => (
      <div style={{ width: 340 }}>
        <Story />
        {/* The tree its button controls is the section's. */}
        <div id="orchard-files" />
      </div>
    ),
  ],
  args: {
    section,
    collapsed: false,
    treeId: 'orchard-files',
    createTarget: section.path,
    collapseRef: null,
    onToggle: fn(),
    onRefresh: fn(),
    onNewFile: fn(),
    onNewFolder: fn(),
    onMenu: fn(),
    openOn: null,
    onCloseMenu: fn(),
  },
} satisfies Meta<typeof FolderBar>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Expanded: Story = {};
export const Collapsed: Story = { args: { collapsed: true } };
export const NestedCreateTarget: Story = { args: { createTarget: `${section.path}/src` } };
export const LongLabel: Story = { args: { section: { ...section, label: LONG_TEXT } } };
export const KeyboardFocus: Story = {
  play: async ({ canvas }) => {
    await userEvent.tab();
    await expect(canvas.getByRole('button', { name: 'Collapse orchard' })).toHaveFocus();
  },
};

export const SharedFolderName: Story = {
  args: {
    section: { ...section, label: 'orchard — preview', parentHint: 'preview' },
  },
};
