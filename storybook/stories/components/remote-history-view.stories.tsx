import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor } from 'storybook/test';
import { assignLanes } from '../../../src/git-graph-render';
import { RemoteHistoryView } from '../../../webview/components/remote-history-view';
import { remoteGitHost, remoteHistoryDoc, remoteReadError } from '../../fixtures/links';
import { reviewCommit, reviewDiff } from '../../fixtures/review';
import { workshop } from '../../fixtures/settings-machines';

const meta = {
  component: RemoteHistoryView,
  title: 'Components/Links/Remote history',
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div className="docpanel" style={{ height: 650, display: 'flex', flexDirection: 'column' }}>
        <Story />
      </div>
    ),
  ],
  args: { doc: remoteHistoryDoc, machineName: workshop.name },
} satisfies Meta<typeof RemoteHistoryView>;
export default meta;
type Story = StoryObj<typeof meta>;

const history = {
  ok: true,
  value: {
    op: 'log',
    commits: [reviewCommit],
    layout: assignLanes([reviewCommit]),
    hasMore: false,
    state: 'ok',
  },
} satisfies NonNullable<Parameters<typeof remoteGitHost>[0]>;
const show = {
  ok: true,
  value: { op: 'show', files: [reviewDiff], truncated: false },
} satisfies NonNullable<Parameters<typeof remoteGitHost>[1]>;
export const Populated: Story = {
  parameters: { host: remoteGitHost(history) },
  play: async ({ canvas }) =>
    expect(await canvas.findByRole('button', { name: /Add sign-in redirect/ })).toBeVisible(),
};
export const Loading: Story = {
  parameters: { host: remoteGitHost() },
  play: async ({ canvas }) => expect(await canvas.findByText('Loading history…')).toBeVisible(),
};
export const Empty: Story = {
  parameters: {
    host: remoteGitHost({
      ok: true,
      value: { op: 'log', commits: [], layout: assignLanes([]), hasMore: false, state: 'empty' },
    }),
  },
  play: async ({ canvas }) => expect(await canvas.findByText('No commits yet.')).toBeVisible(),
};
export const ReadError: Story = { parameters: { host: remoteGitHost(remoteReadError) } };
export const MissingMachine: Story = { args: { doc: { ...remoteHistoryDoc, machine: undefined } } };
const selectCommit: NonNullable<Story['play']> = async ({ canvas }) =>
  userEvent.click(await canvas.findByRole('button', { name: /Add sign-in redirect/ }));

export const CommitLoading: Story = {
  ...Populated,
  play: async (context) => {
    await selectCommit(context);
    await expect(context.canvas.getByText('Loading this commit…')).toBeVisible();
  },
};
export const CommitDiff: Story = {
  parameters: { host: remoteGitHost(history, show) },
  play: async (context) => {
    await selectCommit(context);
    await waitFor(
      () => expect(context.canvasElement.querySelector('.monaco-diff-editor')).toBeVisible(),
      { timeout: 10_000 },
    );
  },
};
export const TruncatedCommit: Story = {
  parameters: {
    host: remoteGitHost(history, { ...show, value: { ...show.value, truncated: true } }),
  },
  play: async (context) => {
    await selectCommit(context);
    await expect(await context.canvas.findByRole('note')).toBeVisible();
  },
};
