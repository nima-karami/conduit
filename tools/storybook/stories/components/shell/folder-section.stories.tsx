import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ComponentProps } from 'react';
import { expect, fn, userEvent } from 'storybook/test';
import { FolderSection } from '../../../../../packages/client/files/folder-section';
import { createTreeStore } from '../../../../../packages/client/prewarm/tree-store';
import { fileActions, filesHost, shellFolders } from '../../../fixtures/shell';
import type { StoryHostSpec } from '../../../host/story-host';

const meta = {
  title: 'Components/Shell/Folder section',
  component: FolderSection,
  parameters: { host: filesHost() },
  decorators: [
    (Story) => (
      <div className="rightpane" style={{ width: 340 }}>
        <Story />
      </div>
    ),
  ],
  args: {
    ...fileActions,
    section: shellFolders[0],
    view: { scrollTop: 0, viewportHeight: 320, rowHeight: 26 },
    collapsed: false,
    onToggleCollapsed: fn(),
    activeTarget: null,
    trees: createTreeStore(),
    rowChanges: new Map(),
    onPerf: fn(),
    handleRef: fn(),
    onDelete: fn(),
    onRenamed: fn(),
    pane: {
      draggedPaths: [],
      dropTargetPath: null,
      committing: false,
      hasClipboard: false,
      setDropTarget: fn(),
      startDrag: fn(),
      endDrag: fn(),
      dropOn: fn(),
      cut: fn(),
      copy: fn(),
      paste: fn(),
      clearClipboard: fn(),
      announce: fn(),
      scrollTo: fn(),
      openFolderMenu: fn(),
      menuButton: null,
      closeMenu: fn(),
    },
  },
} satisfies Meta<typeof FolderSection>;
export default meta;

type Story = StoryObj<typeof meta>;
type OpenMenu = ComponentProps<typeof FolderSection>['pane']['openFolderMenu'];
export const Populated: Story = {
  play: async ({ canvas }) => expect(await canvas.findByText('catalogue.md')).toBeVisible(),
};
export const Collapsed: Story = { args: { collapsed: true } };
export const Empty: Story = { parameters: { host: filesHost([]) } };
export const Loading: Story = {
  parameters: { host: { on: { readDir: fn() } } satisfies StoryHostSpec },
};
export const SelectedFile: Story = {
  play: async ({ canvas }) => {
    const row = await canvas.findByText('catalogue.md');
    await userEvent.click(row);
    await expect(row.closest('[role="treeitem"]')).toHaveAttribute('aria-selected', 'true');
  },
};
export const CreatingFile: Story = {
  args: {
    // The Files view draws the menu: its own story opens the real one.
    pane: {
      ...meta.args.pane,
      openFolderMenu: fn<OpenMenu>((_folder, _at, [first]) => first?.onClick()),
    },
  },
  play: async ({ canvas }) => {
    // By keyboard: a story's pointer is not a real one, and the row draws its actions on hover.
    (await canvas.findByRole('button', { name: 'Folder actions for orchard' })).focus();
    await userEvent.keyboard('{Enter}');
    await expect(await canvas.findByRole('textbox')).toHaveFocus();
  },
};
export const RenamingFile: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByText('catalogue.md'));
    await userEvent.keyboard('{F2}');
    await expect(await canvas.findByRole('textbox')).toHaveValue('catalogue.md');
  },
};
export const ChangedFile: Story = {
  args: { rowChanges: new Map([[`${shellFolders[0].path}/catalogue.md`, 'M']]) },
};
