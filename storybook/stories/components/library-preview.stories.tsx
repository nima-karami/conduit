import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { LibraryPreview } from '../../../webview/components/library-preview';
import { catalogueLibrary, libraryHost } from '../../fixtures/messages';

const meta = {
  title: 'Components/Messages/LibraryPreview',
  component: LibraryPreview,
  parameters: { layout: 'centered', host: libraryHost() },
  decorators: [
    (Story) => (
      <div style={{ width: 650 }}>
        <Story />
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
    await userEvent.click(await canvas.findByRole('button', { name: /Release guides/ }));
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
