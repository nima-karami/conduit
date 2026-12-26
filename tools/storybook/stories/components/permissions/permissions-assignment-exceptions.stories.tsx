import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { PermissionsAssignmentExceptions } from '../../../../../packages/client/permissions/permissions-assignment-exceptions';
import { demoProjects, LONG_TEXT } from '../../../fixtures/base';
import { catalogueAssignment, workerAssignment } from '../../../fixtures/permissions';
import { controlled } from '../../../lib/controlled';

const meta = {
  component: PermissionsAssignmentExceptions,
  title: 'Components/Permissions/Assignment exceptions',
  render: controlled(PermissionsAssignmentExceptions, {
    value: 'assignment',
    onChange: 'onChange',
  }),
  args: {
    assignment: catalogueAssignment,
    spaceName: () => demoProjects[0].name,
    disabled: false,
    onChange: fn(),
  },
} satisfies Meta<typeof PermissionsAssignmentExceptions>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Configured: Story = {};
export const Empty: Story = { args: { assignment: workerAssignment } };
export const Disabled: Story = { args: { disabled: true } };
export const LongSpaceName: Story = { args: { spaceName: () => LONG_TEXT } };
export const KeyboardFocus: Story = {
  play: async ({ canvas }) => {
    await userEvent.tab();
    await expect(canvas.getAllByRole('button', { name: 'Scope' })[0]).toHaveFocus();
  },
};
