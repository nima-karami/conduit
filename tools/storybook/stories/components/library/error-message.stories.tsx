import type { Meta, StoryObj } from '@storybook/react-vite';
import { ErrorMessage } from '../../../../../packages/client/dashboard/library/common';
import { LibraryStage } from '../../../fixtures/library';

const nothing = () => {};

const meta = {
  title: 'Components/Library/ErrorMessage',
  component: ErrorMessage,
  parameters: { layout: 'fullscreen' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const Failed: Story = {
  render: () => (
    <LibraryStage>
      <ErrorMessage message="No answer. Try again." close={nothing} />
    </LibraryStage>
  ),
};
