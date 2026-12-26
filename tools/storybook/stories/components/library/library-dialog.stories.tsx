import type { Meta, StoryObj } from '@storybook/react-vite';
import { Dialog } from '../../../../../packages/client/dashboard/library/common';
import { LibraryStage } from '../../../fixtures/library';

const nothing = () => {};

const meta = {
  title: 'Components/Library/Dialog',
  component: Dialog,
  parameters: { layout: 'fullscreen' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const Asks: Story = {
  render: () => (
    <LibraryStage>
      <Dialog title="Withdraw this change?" close={nothing}>
        It leaves the list of changes.
      </Dialog>
    </LibraryStage>
  ),
};
export const Refused: Story = {
  render: () => (
    <LibraryStage error="No answer. Try again.">
      <Dialog title="Withdraw this change?" close={nothing} />
    </LibraryStage>
  ),
};
