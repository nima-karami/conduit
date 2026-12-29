import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn } from 'storybook/test';
import { SessionPermissionActivity } from '../../../../../packages/client/permissions/session-permission-activity';
import type { ActivityPage } from '../../../../../packages/workspace/conduit-mcp/activity-query';
import { demoActiveSessionId } from '../../../fixtures/base';
import { activityRow, blankActivity, catalogueActivity } from '../../../fixtures/permissions';

const meta = {
  component: SessionPermissionActivity,
  title: 'Components/Permissions/Session permission activity',

  args: {
    sessionId: demoActiveSessionId,
    onOpenActivity: fn(),
    getActivity: fn(
      async (): Promise<ActivityPage | null> => ({ ...catalogueActivity, rows: [activityRow] }),
    ),
  },
} satisfies Meta<typeof SessionPermissionActivity>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Recent: Story = {};
export const Empty: Story = {
  args: { getActivity: fn(async () => blankActivity) },
  play: async ({ canvas }) =>
    expect(await canvas.findByText('No recent activity for this session.')).toBeVisible(),
};
export const Loading: Story = {
  args: { getActivity: fn(() => new Promise<ActivityPage | null>(() => {})) },
  play: async ({ canvas }) =>
    expect(
      await canvas.findByText('Loading activity…', undefined, { timeout: 3000 }),
    ).toBeVisible(),
};
export const ReadFailure: Story = {
  args: { getActivity: fn(async () => null) },
  play: async ({ canvas }) =>
    expect(await canvas.findByText('Activity could not be loaded.')).toBeVisible(),
};
