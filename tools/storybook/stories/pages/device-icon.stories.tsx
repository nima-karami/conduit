import type { Meta, StoryObj } from '@storybook/react-vite';
import { IconDevice } from '../../../../packages/client/pages/entry-icons';

const meta = {
  title: 'Pages/IconDevice',
  component: IconDevice,
  args: { browser: false, name: 'Laptop' },
} satisfies Meta<typeof IconDevice>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Computer: Story = {};
export const Browser: Story = { args: { browser: true, name: 'Laptop · Chrome' } };
export const Phone: Story = { args: { browser: true, name: 'iPhone · Safari' } };
