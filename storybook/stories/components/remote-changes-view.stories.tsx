import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn } from 'storybook/test';
import { RemoteChangesView } from '../../../webview/components/remote-changes-view';
import { demoHome } from '../../fixtures/base';
import { remoteGitHost, remoteReadError, remoteRow } from '../../fixtures/links';
import { reviewChanges } from '../../fixtures/review';

const meta = {
  component: RemoteChangesView,
  title: 'Components/Links/Remote changes',
  args: { row: remoteRow, onOpenDiff: fn(), onOpenHistory: fn() },
} satisfies Meta<typeof RemoteChangesView>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Changes: Story = {
  parameters: {
    host: remoteGitHost({
      ok: true,
      value: { op: 'status', root: demoHome, snapshot: reviewChanges },
    }),
  },
  play: async ({ canvas }) => expect(await canvas.findByText('src/auth.ts')).toBeVisible(),
};
export const Clean: Story = {
  parameters: {
    host: remoteGitHost({
      ok: true,
      value: { op: 'status', root: demoHome, snapshot: { ...reviewChanges, changes: [] } },
    }),
  },
  play: async ({ canvas }) => expect(await canvas.findByText('No changes.')).toBeVisible(),
};
export const NoRepository: Story = {
  parameters: {
    host: remoteGitHost({ ok: true, value: { op: 'status', root: demoHome, snapshot: null } }),
  },
  play: async ({ canvas }) => expect(await canvas.findByText(/No git repository/)).toBeVisible(),
};
export const Loading: Story = {
  parameters: { host: remoteGitHost() },
  play: async ({ canvas }) => expect(await canvas.findByText('Loading changes…')).toBeVisible(),
};
export const ReadError: Story = {
  parameters: { host: remoteGitHost(remoteReadError) },
  play: async ({ canvas }) =>
    expect(await canvas.findByRole('button', { name: 'Retry' })).toBeVisible(),
};
export const Offline: Story = { args: { row: { ...remoteRow, machineState: 'down' } } };
