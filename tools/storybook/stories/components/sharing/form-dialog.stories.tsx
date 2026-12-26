import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { FormDialog } from '../../../../../packages/client/sharing/form-dialog';

const meta = {
  title: 'Components/Sharing/FormDialog',
  component: FormDialog,
  args: {
    title: 'New role',
    action: 'Create',
    ready: true,
    busy: false,
    error: null,
    onSubmit: fn(),
    onClose: fn(),
    children: (
      <input className="ns-input sharing__input" aria-label="Name" defaultValue="Auditor" />
    ),
  },
} satisfies Meta<typeof FormDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Ready: Story = {};
export const Busy: Story = { args: { busy: true } };
export const Refused: Story = { args: { error: 'Can’t reach Conduit Cloud.' } };
export const Danger: Story = { args: { title: 'Delete Auditor?', action: 'Delete', danger: true } };
