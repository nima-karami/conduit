import type { Meta, StoryObj } from '@storybook/react-vite';
import { Friction } from '../../../../../packages/client/dashboard/library/friction';
import { LibraryStage } from '../../../fixtures/library';

const nothing = () => {};

const meta = {
  title: 'Components/Library/Friction',
  component: Friction,
  parameters: { layout: 'fullscreen' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const Entries: Story = {
  render: () => (
    <LibraryStage>
      <Friction adding={false} open={nothing} close={nothing} />
    </LibraryStage>
  ),
};
export const Adding: Story = {
  render: () => (
    <LibraryStage>
      <Friction adding open={nothing} close={nothing} />
    </LibraryStage>
  ),
};
