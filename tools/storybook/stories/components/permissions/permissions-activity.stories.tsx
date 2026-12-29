import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn } from 'storybook/test';
import { PermissionsActivity } from '../../../../../packages/client/permissions/permissions-activity';
import type { ActivityPage } from '../../../../../packages/workspace/conduit-mcp/activity-query';
import { demoActiveSessionId } from '../../../fixtures/base';
import { blankActivity, catalogueActivity, remoteActivity } from '../../../fixtures/permissions';
import { workshop } from '../../../fixtures/settings-machines';

const meta = {
  component: PermissionsActivity,
  title: 'Components/Permissions/Activity',

  args: {
    getActivity: fn(async (): Promise<ActivityPage | null> => catalogueActivity),
    sessions: [{ id: demoActiveSessionId, name: 'Catalogue review' }],
    machines: [{ id: workshop.machineId, name: workshop.name }],
    allowOnce: fn(async () => true),
    onAddException: fn(),
  },
} satisfies Meta<typeof PermissionsActivity>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Recent: Story = {};
export const Empty: Story = {
  args: { getActivity: fn(async () => blankActivity) },
  play: async ({ canvas }) => expect(await canvas.findByText('No activity found.')).toBeVisible(),
};
export const Loading: Story = {
  args: { getActivity: fn(() => new Promise<ActivityPage | null>(() => {})) },
  play: async ({ canvas }) =>
    expect(
      await canvas.findByText('Loading activity…', undefined, { timeout: 3000 }),
    ).toBeVisible(),
};
export const ReadFailure: Story = {
  args: {
    getActivity: fn(async () => ({ ...blankActivity, error: 'Could not read the activity log.' })),
  },
  play: async ({ canvas }) =>
    expect(await canvas.findByText('Could not read the activity log.')).toBeVisible(),
};
export const RemoteMachine: Story = {
  args: {
    machineId: workshop.machineId,
    getActivity: fn(async () => ({ ...blankActivity, rows: [remoteActivity] })),
  },
};
export const OlderEntriesAvailable: Story = {
  args: {
    getActivity: fn(async () => ({ ...catalogueActivity, next: 'orchard-earlier-activity' })),
  },
};
