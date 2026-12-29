import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, userEvent } from 'storybook/test';
import { FilesView } from '../../../../../packages/client/files/files-view';
import { createTreeStore } from '../../../../../packages/client/prewarm/tree-store';
import { LONG_TEXT } from '../../../fixtures/base';
import {
  fileActions,
  filesHost,
  shellEntries,
  shellFolders,
  shellSession,
} from '../../../fixtures/shell';
import type { StoryHostSpec } from '../../../host/story-host';

const meta = {
  title: 'Components/Shell/Files view',
  component: FilesView,
  parameters: { host: filesHost() },
  decorators: [
    (Story) => (
      <div className="rightpane" style={{ width: 340, height: 440 }}>
        <Story />
      </div>
    ),
  ],
  args: {
    ...fileActions,
    sessionId: shellSession.id,
    sections: shellFolders.slice(0, 1),
    rowChanges: new Map(),
    osDropSeam: false,
    folderUi: { trees: createTreeStore(), collapsed: new Set() },
    activeTarget: null,
    onOpenMatch: fn(),
    onDelete: fn(),
    onRenamed: fn(),
    filesPaneRef: { current: null },
    searchPaneRef: { current: null },
  },
} satisfies Meta<typeof FilesView>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Populated: Story = {
  play: async ({ canvas }) => expect(await canvas.findByText('catalogue.md')).toBeVisible(),
};
export const CreatingFile: Story = {
  play: async ({ canvas }) => {
    // By keyboard: a story's pointer is not a real one, and the row draws its actions on hover.
    (await canvas.findByRole('button', { name: 'Folder actions for orchard' })).focus();
    await userEvent.keyboard('{Enter}');
    await screen.findByRole('menuitem', { name: 'New file at root of orchard' });
    await userEvent.keyboard('{Enter}');
    await expect(await canvas.findByRole('textbox')).toHaveFocus();
  },
};
export const Empty: Story = { parameters: { host: filesHost([]) } };
export const WaitingForDirectory: Story = {
  parameters: { host: { on: { readDir: fn() } } satisfies StoryHostSpec },
};
export const MissingAttachedFolder: Story = { args: { sections: shellFolders } };
export const LongFilename: Story = {
  parameters: { host: filesHost([...shellEntries, { name: `${LONG_TEXT}.md`, kind: 'file' }]) },
};

export const SearchMode: Story = {
  parameters: {
    host: {
      on: {
        contentSearch: ({ root, requestId }, emit) =>
          emit({ type: 'contentSearchResults', root, requestId, results: [], truncated: false }),
      },
    } satisfies StoryHostSpec,
  },
  play: async ({ canvas }) => {
    await userEvent.type(canvas.getByPlaceholderText('Search in files'), 'catalogue');
    await expect(await canvas.findByText('No results')).toBeVisible();
  },
};
