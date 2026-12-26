import type { Meta, StoryObj } from '@storybook/react-vite';
import { Erase } from '../../../../../packages/client/dashboard/library/history';
import { LibraryStage } from '../../../fixtures/library';

const nothing = () => {};

const meta = {
  title: 'Components/Library/Erase',
  component: Erase,
  parameters: { layout: 'fullscreen' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const ChooseFile: Story = {
  render: () => (
    <LibraryStage>
      <Erase path="" close={nothing} done={nothing} />
    </LibraryStage>
  ),
};
export const OneFile: Story = {
  render: () => (
    <LibraryStage>
      <Erase path="shop/test-accounts.md" close={nothing} done={nothing} />
    </LibraryStage>
  ),
};
