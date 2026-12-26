import type { Meta, StoryObj } from '@storybook/react-vite';
import { Person } from '../../../../../packages/client/dashboard/library/common';
import { LibraryStage } from '../../../fixtures/library';

const meta = {
  title: 'Components/Library/Person',
  component: Person,
  parameters: { layout: 'fullscreen' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const Member: Story = {
  render: () => (
    <LibraryStage>
      <Person id="s" />
    </LibraryStage>
  ),
};
export const FormerMember: Story = {
  render: () => (
    <LibraryStage>
      <Person id="gone" />
    </LibraryStage>
  ),
};
