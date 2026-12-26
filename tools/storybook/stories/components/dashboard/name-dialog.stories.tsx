import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen } from 'storybook/test';
import { NameDialog } from '../../../../../packages/client/dashboard/name-dialog';

const meta = {
  title: 'Components/Dashboard/NameDialog',
  component: NameDialog,
  parameters: { layout: 'fullscreen' },
  args: {
    title: 'Rename machine',
    action: 'Save',
    initial: 'Workstation',
    onSave: async () => 'Couldn’t rename Workstation',
    onClose: fn(),
  },
} satisfies Meta<typeof NameDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Renaming: Story = {};
export const Failed: Story = {
  play: async ({ userEvent }) => {
    await userEvent.type(await screen.findByLabelText('Name'), ' 2{Enter}');
    await expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t rename Workstation');
  },
};
