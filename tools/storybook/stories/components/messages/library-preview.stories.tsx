import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import {
  LibraryPreview,
  LibraryTree,
} from '../../../../../packages/client/library/library-preview';
import { catalogueLibrary, libraryHost } from '../../../fixtures/messages';

const libraryPreviewHost = libraryHost();

const meta = {
  title: 'Components/Messages/LibraryPreview',
  component: LibraryPreview,
  parameters: { layout: 'centered', host: libraryPreviewHost },
  decorators: [
    (Story) => (
      <div style={{ width: 650 }}>
        <LibraryTree>
          <tbody>
            <Story />
          </tbody>
        </LibraryTree>
      </div>
    ),
  ],
  args: { collection: catalogueLibrary, revision: 1, onAction: fn(), busy: false },
} satisfies Meta<typeof LibraryPreview>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Populated: Story = {};
export const ExpandedSource: Story = {
  play: async ({ canvas }) => {
    const source = await canvas.findByRole('button', { name: /^Release guides/, expanded: true });
    await userEvent.click(source);
    await expect(source).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(source);
    await expect(await canvas.findByText('release-checklist.md')).toBeVisible();
  },
};
export const Empty: Story = { args: { collection: { ...catalogueLibrary, sources: [] } } };
export const Indexing: Story = {
  args: { statuses: { 's-14b956af': { state: 'indexing', files: 0, capped: false } } },
};
export const MissingSource: Story = {
  args: { statuses: { 's-14b956af': { state: 'missing', files: 0, capped: false } } },
};
export const RoleView: Story = { args: { view: { role: 'Worker', readable: true } } };

export const EmptySource: Story = {
  parameters: {
    host: {
      ...libraryPreviewHost,
      bridge: {
        library: {
          ...libraryPreviewHost.bridge.library,
          async preview() {
            return { ok: true as const, value: [] };
          },
        },
      },
    },
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('No files to show.')).toBeVisible();
  },
};
