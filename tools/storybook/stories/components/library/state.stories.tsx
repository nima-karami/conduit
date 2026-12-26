import type { Meta, StoryObj } from '@storybook/react-vite';
import { State } from '../../../../../packages/client/dashboard/library/common';
import { LibraryStage } from '../../../fixtures/library';

const meta = {
  title: 'Components/Library/State',
  component: State,
  parameters: { layout: 'fullscreen' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const Loading: Story = {
  render: () => (
    <LibraryStage>
      <State />
    </LibraryStage>
  ),
};
export const Empty: Story = {
  render: () => (
    <LibraryStage>
      <State empty="No changes" />
    </LibraryStage>
  ),
};
export const Failed: Story = {
  render: () => (
    <LibraryStage>
      <State error="Offline" />
    </LibraryStage>
  ),
};
