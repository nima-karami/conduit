import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import {
  LibraryPreview,
  LibraryTree,
} from '../../../../../packages/client/library/library-preview';
import { catalogueLibrary, libraryHost } from '../../../fixtures/messages';

const meta = {
  title: 'Components/Messages/LibraryTree',
  component: LibraryTree,
  parameters: { layout: 'centered', host: libraryHost() },

  args: {
    children: (
      <LibraryPreview
        collection={catalogueLibrary}
        revision={1}
        onAction={fn()}
        busy={false}
        view={{ role: 'Worker', readable: true }}
      />
    ),
  },
} satisfies Meta<typeof LibraryTree>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Fields: Story = {};
export const NoSources: Story = {
  args: {
    children: (
      <LibraryPreview
        collection={{ ...catalogueLibrary, sources: [] }}
        revision={1}
        onAction={fn()}
        busy={false}
        view={{ role: 'Worker', readable: true }}
      />
    ),
  },
};
export const KeyboardNavigation: Story = {
  play: async ({ canvas }) => {
    const collection = await canvas.findByRole('row', { name: /^Orchard handbook collection/ });
    collection.focus();
    await userEvent.keyboard('{ArrowDown}');
    await expect(await canvas.findByRole('row', { name: /^Release guides/ })).toHaveFocus();
  },
};
