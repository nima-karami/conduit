import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import { LibraryChangesCount } from '../../../../../packages/client/dashboard/library/section';
import { LibraryStage } from '../../../fixtures/library';

const meta = {
  title: 'Components/Library/Changes count',
  component: LibraryChangesCount,
  parameters: { layout: 'centered' },
} satisfies Meta<typeof LibraryChangesCount>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Waiting: Story = {
  render: () => (
    <LibraryStage>
      <LibraryChangesCount />
    </LibraryStage>
  ),
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByText(/^\d+$/)).toBeVisible();
  },
};
