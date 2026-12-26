import type { Meta, StoryObj } from '@storybook/react-vite';
import { History } from '../../../../../packages/client/dashboard/library/history';
import { LibraryStage } from '../../../fixtures/library';

const nothing = () => {};

const meta = {
  title: 'Components/Library/History',
  component: History,
  parameters: { layout: 'fullscreen' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const Versions: Story = {
  render: () => (
    <LibraryStage>
      <History compare={nothing} open={nothing} />
    </LibraryStage>
  ),
};
