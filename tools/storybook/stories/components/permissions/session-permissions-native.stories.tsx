import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { SessionPermissionsNative } from '../../../../../packages/client/permissions/session-permissions-native';
import type { CodexPostureView } from '../../../../../packages/workspace/contracts/native-launch';
import { catalogueNative, permissionTime } from '../../../fixtures/permissions';

const reading = {
  status: 'known',
  reportedAt: Date.parse(permissionTime),
  sandbox: 'read-only',
  approval: 'on-request',
} as const;
const meta = {
  component: SessionPermissionsNative,
  title: 'Components/Permissions/Session permissions native',

  args: {
    native: catalogueNative,
    posture: { status: 'unavailable' },
    handStarted: false,
    applyNative: true,
    onApplyNativeChange: fn(),
  },
} satisfies Meta<typeof SessionPermissionsNative>;
export default meta;

type Story = StoryObj<typeof meta>;

export const LaunchSettings: Story = {};
export const HandStarted: Story = {
  args: {
    handStarted: true,
    native: { ...catalogueNative, atLaunch: null, next: { status: 'not-applicable' } },
  },
};
export const LinkedThread: Story = {
  args: {
    posture: {
      status: 'linked',
      source: 'linked-codex-thread',
      freshness: 'current',
      reading: reading,
      lastKnown: null,
    },
  },
};
export const StaleThread: Story = {
  args: {
    posture: {
      status: 'linked',
      source: 'linked-codex-thread',
      freshness: 'stale',
      reading: null,
      lastKnown: reading,
    },
  },
};
export const LinkFailed: Story = {
  args: { onLinkThread: fn(async (): Promise<CodexPostureView> => ({ status: 'unavailable' })) },
  play: async ({ canvas }) => {
    await userEvent.type(canvas.getByRole('textbox'), '1a5aaabd-0cd5-4de1-8f42-266cf72150c1');
    await userEvent.click(canvas.getByRole('button', { name: 'Link thread' }));
    await expect(
      await canvas.findByText('Could not link the thread. Check the UUID and try again.'),
    ).toBeVisible();
  },
};
