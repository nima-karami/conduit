import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { SignOutHere } from '../../../../packages/client/pages/sign-out-dialog';
import { withAnswers } from '../../fixtures/entry';

const meta = {
  title: 'Pages/SignOutHere',
  component: SignOutHere,
  args: { onClose: fn() },
} satisfies Meta<typeof SignOutHere>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { render: (args) => withAnswers(<SignOutHere {...args} />) };
