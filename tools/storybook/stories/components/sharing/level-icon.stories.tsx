import type { Meta, StoryObj } from '@storybook/react-vite';
import { LevelIcon } from '../../../../../packages/client/sharing/resource-glyph';

const meta = {
  title: 'Components/Sharing/LevelIcon',
  component: LevelIcon,
} satisfies Meta<typeof LevelIcon>;
export default meta;
type Story = StoryObj<typeof meta>;

export const View: Story = { args: { level: 'view' } };
export const Control: Story = { args: { level: 'control' } };
export const ControlAndStart: Story = { args: { level: 'control-start' } };
