import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { SessionPermissionExceptions } from '../../../../../packages/client/permissions/session-permission-exceptions';
import { demoSessions } from '../../../fixtures/base';
import { catalogueAssignment, workerAssignment } from '../../../fixtures/permissions';
import { controlled } from '../../../lib/controlled';

const meta = {
  component: SessionPermissionExceptions,
  title: 'Components/Permissions/Session permission exceptions',
  render: controlled(SessionPermissionExceptions, { value: 'assignment', onChange: 'onChange' }),
  args: {
    session: demoSessions[0],
    assignment: catalogueAssignment,
    disabled: false,
    onChange: fn(),
  },
} satisfies Meta<typeof SessionPermissionExceptions>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Configured: Story = {};
export const Empty: Story = { args: { assignment: workerAssignment } };
export const ReadOnly: Story = { args: { disabled: true } };
