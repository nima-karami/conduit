import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, waitFor } from 'storybook/test';
import { RemoteDiffView } from '../../../webview/components/remote-diff-view';
import { remoteDiffDoc, remoteGitHost, remoteReadError } from '../../fixtures/links';
import { reviewDiff } from '../../fixtures/review';
import { workshop } from '../../fixtures/settings-machines';

const meta = {
  component: RemoteDiffView,
  title: 'Components/Links/Remote diff',
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div className="docpanel" style={{ height: 600, display: 'flex', flexDirection: 'column' }}>
        <Story />
      </div>
    ),
  ],
  args: { doc: remoteDiffDoc, machineName: workshop.name },
} satisfies Meta<typeof RemoteDiffView>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Populated: Story = {
  parameters: { host: remoteGitHost({ ok: true, value: { op: 'diff', file: reviewDiff } }) },
  play: async ({ canvasElement }) =>
    waitFor(() => expect(canvasElement.querySelector('.monaco-diff-editor')).toBeVisible(), {
      timeout: 10_000,
    }),
};
export const Loading: Story = {
  parameters: { host: remoteGitHost() },
  play: async ({ canvas }) => expect(await canvas.findByText('Loading diff…')).toBeVisible(),
};
export const ReadError: Story = { parameters: { host: remoteGitHost(remoteReadError) } };
export const MissingRepository: Story = {
  args: { doc: { ...remoteDiffDoc, repoRoot: undefined } },
};
export const Oversized: Story = {
  parameters: {
    host: remoteGitHost({
      ok: true,
      value: {
        op: 'diff',
        file: { ...reviewDiff, head: '', work: '', oversize: { bytes: 3 * 1024 * 1024 } },
      },
    }),
  },
  play: async ({ canvas }) => expect(await canvas.findByText(/too large to diff/)).toBeVisible(),
};
