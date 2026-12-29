import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { PermissionsActivityWhy } from '../../../../../packages/client/permissions/permissions-activity-why';
import type { ActivityDecisionTraceV1 } from '../../../../../packages/workspace/conduit-mcp/policy-types';
import { demoActiveSessionId, demoHome, demoProjects, LONG_TEXT } from '../../../fixtures/base';
import {
  activityRow,
  catalogueProfile,
  permissionTime,
  remoteActivity,
} from '../../../fixtures/permissions';

const point = { kind: 'session', sessionId: demoActiveSessionId } as const;
const trace: ActivityDecisionTraceV1 = {
  v: 1,
  decidedAt: permissionTime,
  facts: {
    v: 1,
    principal: { ...point, launchedCli: 'codex', generation: 1, projectId: demoProjects[0].id },
    tool: 'open_file',
    targets: [
      {
        path: activityRow.target,
        folder: demoHome,
        sessionId: null,
        projectId: demoProjects[0].id,
      },
    ],
    masterOn: true,
    toYou: false,
    forceAsk: false,
  },
  decision: 'deny',
  reason: { by: 'profile', point, profileId: catalogueProfile.id },
  rule: { when: null, reach: 'self', move: null },
  forcedAsk: false,
  assignment: { point, profileId: catalogueProfile.id, profileName: catalogueProfile.name },
  runtime: { outcome: 'not-reached', code: null },
  stages: ['floors', 'explicit-deny', 'grants', 'assignment'],
  withoutWinner: null,
};
const meta = {
  component: PermissionsActivityWhy,
  title: 'Components/Permissions/Activity why',

  args: {
    row: { ...activityRow, trace },
    canAllowOnce: true,
    canEditException: true,
    onAllowOnce: fn(async () => true),
    onAddException: fn(),
    onClose: fn(),
  },
} satisfies Meta<typeof PermissionsActivityWhy>;
export default meta;

type Story = StoryObj<typeof meta>;

export const DecisionTrace: Story = {
  play: async ({ canvas }) =>
    expect(canvas.getByRole('heading', { name: /Why was this denied/ })).toHaveFocus(),
};
export const LegacyEntry: Story = { args: { row: activityRow } };
export const RemoteEntry: Story = {
  args: { row: remoteActivity, canAllowOnce: false, canEditException: false },
};
export const ObservedOnly: Story = {
  args: {
    row: { ...activityRow, lane: 'observed', decision: null, outcome: 'ok', target: LONG_TEXT },
    canAllowOnce: false,
  },
};
export const CheckPending: Story = {
  args: {
    row: {
      ...activityRow,
      action: 'close_session',
      target: 'auth-checks',
      trace: {
        ...trace,
        reason: { by: 'deny', point },
        facts: {
          ...trace.facts,
          tool: 'close_session',
          targets: [
            {
              path: null,
              folder: demoHome,
              sessionId: 'auth-checks',
              projectId: demoProjects[0].id,
            },
          ],
        },
      },
    },
    onAllowOnce: fn(() => new Promise<boolean>(() => {})),
  },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Allow this once' }));
    const button = canvas.getByRole('button', { name: 'Allow this once' });
    await expect(button).toBeDisabled();
    await expect(button).toHaveAttribute('aria-busy', 'true');
  },
};
