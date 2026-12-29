import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { SearchPane } from '../../../../../packages/client/search/search-pane';
import type { SearchFileResult } from '../../../../../packages/workspace/files/content-search';
import { LONG_TEXT } from '../../../fixtures/base';
import { shellFolders, shellSession } from '../../../fixtures/shell';
import type { StoryHostSpec } from '../../../host/story-host';

const result: SearchFileResult = {
  rel: 'catalogue.md',
  abs: `${shellSession.home}/catalogue.md`,
  matches: [{ line: 12, column: 5, lineText: 'The orchard catalogue groups varieties by region.' }],
};
function searchHost(results: SearchFileResult[], error?: string): StoryHostSpec {
  return {
    on: {
      contentSearch: ({ root, requestId }, emit) =>
        emit({ type: 'contentSearchResults', root, requestId, results, truncated: false, error }),
    },
  };
}
const meta = {
  title: 'Components/Shell/Search pane',
  component: SearchPane,
  decorators: [
    (Story) => (
      <div className="rightpane" style={{ width: 380, height: 520 }}>
        <Story />
      </div>
    ),
  ],
  parameters: { host: searchHost([result]) },
  args: {
    sessionId: shellSession.id,
    folders: shellFolders.slice(0, 1),
    onOpenMatch: fn(),
    onTextChange: fn(),
  },
} satisfies Meta<typeof SearchPane>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Idle: Story = {};
export const Results: Story = {
  play: async ({ canvas }) => {
    await userEvent.type(canvas.getByPlaceholderText('Search in files'), 'orchard');
    await expect(await canvas.findByRole('button', { name: /catalogue\.md/ })).toBeVisible();
  },
};
export const Loading: Story = {
  parameters: { host: { on: { contentSearch: fn() } } satisfies StoryHostSpec },
  play: async ({ canvas }) => {
    await userEvent.type(canvas.getByPlaceholderText('Search in files'), 'orchard');
    await expect(
      await canvas.findByText('Searching…', undefined, { timeout: 3000 }),
    ).toHaveAttribute('role', 'status');
  },
};
export const NoMatches: Story = {
  parameters: { host: searchHost([]) },
  play: async ({ canvas }) => {
    await userEvent.type(canvas.getByPlaceholderText('Search in files'), 'meadow');
    await expect(await canvas.findByText('No results')).toBeVisible();
  },
};
export const SearchError: Story = {
  parameters: { host: searchHost([], 'The orchard directory could not be read.') },
  play: async ({ canvas }) => {
    await userEvent.type(canvas.getByPlaceholderText('Search in files'), 'orchard');
    await expect(await canvas.findByRole('alert')).toHaveTextContent(
      'The orchard directory could not be read.',
    );
  },
};
export const LongMatch: Story = {
  parameters: {
    host: searchHost([
      {
        ...result,
        matches: [{ ...result.matches[0], lineText: `The orchard catalogue. ${LONG_TEXT}` }],
      },
    ]),
  },
  play: Results.play,
};
export const Filters: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Toggle include/exclude filters' }));
    await expect(canvas.getByPlaceholderText(/files to include/)).toBeVisible();
  },
};
export const NoSearchableFolders: Story = {
  args: { folders: shellFolders.slice(1) },
  play: async ({ canvas }) => {
    await expect(canvas.getByPlaceholderText('Search in files')).toBeVisible();
    await expect(canvas.queryByText('Type to search across the project.')).not.toBeInTheDocument();
  },
};
export const NameMatch: Story = {
  parameters: { host: searchHost([{ ...result, nameMatch: true, matches: [] }]) },
  play: async ({ canvas }) => {
    await userEvent.type(canvas.getByPlaceholderText('Search in files'), 'catalogue');
    await expect(await canvas.findByRole('button', { name: /catalogue\.md/ })).toBeVisible();
  },
};
export const PartialResults: Story = {
  parameters: {
    host: {
      on: {
        contentSearch: ({ root, requestId }, emit) =>
          emit({
            type: 'contentSearchResults',
            root,
            requestId,
            results: [result],
            truncated: true,
            truncatedBy: 'time',
          }),
      },
    } satisfies StoryHostSpec,
  },
  play: Results.play,
};
export const ScopedSearch: Story = {
  args: {
    scope: {
      scope: 'repo',
      onScope: fn(),
      chipFolders: [shellSession.home],
      activeRepo: { root: shellSession.home, label: 'Orchard catalogue' },
    },
  },
  play: async ({ canvas }) =>
    expect(canvas.getByRole('button', { name: /search scope: orchard catalogue/i })).toBeVisible(),
};

export const MultipleFolders: Story = {
  args: { folders: shellFolders.map((folder) => ({ ...folder, missing: false })) },
  parameters: {
    host: {
      on: {
        contentSearch: ({ root, requestId }, emit) =>
          emit({
            type: 'contentSearchResults',
            requestId,
            root,
            results: [{ ...result, abs: `${root}/catalogue.md` }],
            truncated: false,
          }),
      },
    } satisfies StoryHostSpec,
  },
  play: async ({ canvas }) => {
    await userEvent.type(canvas.getByPlaceholderText('Search in files'), 'orchard');
    await expect(await canvas.findByRole('heading', { name: /catalogue-notes/ })).toBeVisible();
  },
};
export const CollapsedMatches: Story = {
  play: async ({ canvas }) => {
    await userEvent.type(canvas.getByPlaceholderText('Search in files'), 'orchard');
    await expect(await canvas.findByTitle('Open catalogue.md:12')).toBeVisible();
    await userEvent.click(canvas.getByTitle('catalogue.md'));
    await expect(canvas.queryByTitle('Open catalogue.md:12')).not.toBeInTheDocument();
  },
};
