import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { PermissionDialog } from '../../../../../packages/client/permissions/review-changes';

const meta = {
  component: PermissionDialog,
  title: 'Components/Permissions/Permission dialog',
  args: {
    title: 'New role',
    onClose: fn(),
    children: (
      <label>
        Name <input data-modal-default />
      </label>
    ),
  },
} satisfies Meta<typeof PermissionDialog>;
export default meta;

export const NewRole: StoryObj<typeof meta> = {};
