import type { Meta, StoryObj } from '@storybook/react-vite';
import { Trash2 } from 'lucide-react';
import { Icon } from '../../../../../packages/client/dashboard/library/common';
import { LibraryStage } from '../../../fixtures/library';

const nothing = () => {};

const meta = {
  title: 'Components/Library/Icon',
  component: Icon,
  parameters: { layout: 'fullscreen' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const Enabled: Story = {
  render: () => (
    <LibraryStage>
      <Icon name="Erase from history" onClick={nothing}>
        <Trash2 size={14} />
      </Icon>
    </LibraryStage>
  ),
};
export const Disabled: Story = {
  render: () => (
    <LibraryStage>
      <Icon name="Erase from history" disabled onClick={nothing}>
        <Trash2 size={14} />
      </Icon>
    </LibraryStage>
  ),
};
