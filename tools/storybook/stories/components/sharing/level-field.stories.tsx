import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { fn } from 'storybook/test';
import { LevelField } from '../../../../../packages/client/sharing/level-field';
import '../../../../../packages/client/sharing/sharing.css';

const meta = {
  title: 'Components/Sharing/LevelField',
  component: LevelField,
  args: {
    label: 'Access',
    levels: ['view', 'control', 'control-start'],
    value: 'view',
    onChange: fn(),
  },
  render: function Chosen(args) {
    const [value, setValue] = useState(args.value);
    return <LevelField {...args} value={value} onChange={setValue} />;
  },
} satisfies Meta<typeof LevelField>;
export default meta;
type Story = StoryObj<typeof meta>;

export const AllLevels: Story = { args: { reason: () => null } };
export const LessThanAll: Story = {
  args: { reason: (level) => (level === 'view' ? null : 'Their role allows View.') },
};
