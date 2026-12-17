import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { SessionPermissionAddChange } from '../../../webview/components/session-permission-exceptions';
import { demoSessions } from '../../fixtures/base';
import { catalogueProfile } from '../../fixtures/permissions';

const meta = {
  component: SessionPermissionAddChange,
  title: 'Components/Permissions/Session permission add change',

  args: {
    session: demoSessions[0],
    disabled: false,
    role: catalogueProfile,
    onAdd: fn(),
    onCancel: fn(),
  },
} satisfies Meta<typeof SessionPermissionAddChange>;
export default meta;

type Story = StoryObj<typeof meta>;

export const NewException: Story = {};
export const Disabled: Story = { args: { disabled: true } };
export const NoHomeOrSpace: Story = {
  args: { session: { ...demoSessions[0], home: '', projectId: undefined } },
};
