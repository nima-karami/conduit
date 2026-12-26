import type { Meta, StoryObj } from '@storybook/react-vite';
import { Changes } from '../../../../../packages/client/dashboard/library/changes';
import { LibraryStage } from '../../../fixtures/library';

const nothing = () => {};

const meta = {
  title: 'Components/Library/Changes',
  component: Changes,
  parameters: { layout: 'fullscreen' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const Waiting: Story = {
  render: () => (
    <LibraryStage>
      <Changes open={nothing} />
    </LibraryStage>
  ),
};
