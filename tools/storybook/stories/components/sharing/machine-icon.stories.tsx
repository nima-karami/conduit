import type { Meta, StoryObj } from '@storybook/react-vite';
import { IconMachine } from '../../../../../packages/client/sharing/resource-glyph';

const meta = {
  title: 'Components/Sharing/IconMachine',
  component: IconMachine,
} satisfies Meta<typeof IconMachine>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Computer: Story = { args: { form: 'full' } };
export const Server: Story = { args: { form: 'lite' } };
