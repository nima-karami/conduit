import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { NativeImpactNotice } from '../../../webview/components/native-impact-notice';
import { demoActiveSessionId, demoSessions, LONG_TEXT } from '../../fixtures/base';
import { codexReadOnly, codexWorkspace } from '../../fixtures/permissions';

const notice = {
  id: 'catalogue-native-impact',
  total: 1,
  rows: [
    {
      sessionId: demoActiveSessionId,
      before: { status: 'available' as const, intent: codexWorkspace },
      after: { status: 'available' as const, intent: codexReadOnly },
    },
  ],
};
const meta = {
  component: NativeImpactNotice,
  title: 'Components/Permissions/Native impact notice',
  args: { notice, sessions: demoSessions, dismiss: fn(async () => true), openSettings: fn() },
} satisfies Meta<typeof NativeImpactNotice>;
export default meta;
type Story = StoryObj<typeof meta>;
export const OneAgent: Story = {};
export const LongAgentLabel: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByText('Affected sessions'));
    await expect(await canvas.findByText(new RegExp(LONG_TEXT.slice(0, 25)))).toBeVisible();
  },
  args: {
    sessions: demoSessions.map((row) =>
      row.id === demoActiveSessionId ? { ...row, name: LONG_TEXT } : row,
    ),
  },
};
export const MoreAffected: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByText('Affected sessions'));
    await expect(await canvas.findByText('Showing 1 of 12 affected sessions.')).toBeVisible();
  },
  args: { notice: { ...notice, total: 12 } },
};
export const DismissFailed: Story = {
  args: { dismiss: fn(async () => false) },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: /Dismiss/ }));
    await expect(await canvas.findByText(/Could not dismiss/i)).toBeVisible();
  },
};
