import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { Roles } from '../../../../../packages/client/dashboard/library/access';
import { LibraryStage } from '../../../fixtures/library';

function Picked({ first }: { first: string[] }) {
  const [roles, set] = useState(first);
  return <Roles roles={roles} set={set} />;
}

const meta = {
  title: 'Components/Library/Roles',
  component: Roles,
  parameters: { layout: 'fullscreen' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const Some: Story = {
  render: () => (
    <LibraryStage>
      <Picked first={['Worker', 'Lead']} />
    </LibraryStage>
  ),
};
export const None: Story = {
  render: () => (
    <LibraryStage>
      <Picked first={[]} />
    </LibraryStage>
  ),
};
