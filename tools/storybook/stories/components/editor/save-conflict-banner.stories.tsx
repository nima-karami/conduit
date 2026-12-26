import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect } from 'storybook/test';
import { SaveConflictBanner } from '../../../../../packages/client/editor/save-conflict-banner';

const meta = {
  title: 'Components/Editor/Save Conflict Banner',
  component: SaveConflictBanner,
  args: { path: '/demo/orchard/packing-list.md', name: 'packing-list.md', conflict: 'changed' },
} satisfies Meta<typeof SaveConflictBanner>;
export default meta;

type Story = StoryObj<typeof meta>;

export const ChangedOnDisk: Story = {
  play: async ({ canvas }) =>
    expect(canvas.getByRole('button', { name: 'Reload from disk' })).toBeVisible(),
};

export const DeletedOnDisk: Story = {
  args: { conflict: 'deleted' },
  play: async ({ canvas }) => expect(canvas.getByRole('button', { name: 'Close' })).toBeVisible(),
};
