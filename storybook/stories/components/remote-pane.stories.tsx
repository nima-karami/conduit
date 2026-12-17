import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, waitFor } from 'storybook/test';
import type { RemoteAttachResult } from '../../../src/protocol';
import { RemotePane } from '../../../webview/components/remote-pane';
import { remoteRow } from '../../fixtures/links';
import type { StoryHostSpec } from '../../host/story-host';

function paneHost(result?: RemoteAttachResult): StoryHostSpec {
  return {
    on: {
      'remote:attach': ({ requestId }, emit) => {
        if (result) emit({ type: 'remote:attached', requestId, result });
      },
      'remote:detach': () => {},
      'remote:resize': () => {},
      'remote:input': () => {},
    },
  };
}

const live = {
  ok: true,
  viewId: 'orchard-terminal-view',
  firstPaint: 'Catalogue review\r\n✓ Verified 14 entries\r\n$ ',
  size: { cols: 82, rows: 23 },
  windowsPty: null,
  drive: true,
} satisfies RemoteAttachResult;

const meta = {
  component: RemotePane,
  title: 'Components/Links/Remote pane',
  parameters: { layout: 'fullscreen', host: paneHost() },
  decorators: [
    (Story) => (
      <div style={{ width: '100%', height: 600 }}>
        <Story />
      </div>
    ),
  ],
  args: {
    remote: remoteRow.key,
    machineName: remoteRow.machineName,
    label: remoteRow.session.label,
    agentId: remoteRow.session.agent,
    folder: remoteRow.session.home,
    ended: false,
    visible: true,
    onReconnect: fn(),
    onClosed: fn(),
  },
} satisfies Meta<typeof RemotePane>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Connected: Story = {
  parameters: { host: paneHost(live) },
  play: async ({ canvasElement }) =>
    waitFor(() => expect(canvasElement.querySelector('.xterm-screen canvas')).toBeVisible(), {
      timeout: 10_000,
    }),
};
export const ReadOnly: Story = {
  parameters: { host: paneHost({ ...live, drive: false }) },
  play: async ({ canvas }) => expect(await canvas.findByText(/Read only:/)).toBeVisible(),
};
export const Attaching: Story = {};
export const Offline: Story = { args: { offline: true } };
export const ControllerRestarting: Story = { args: { unavailable: 'server' } };
export const MachineRemoved: Story = { args: { unavailable: 'removed' } };
export const Exited: Story = { args: { ended: true } };
export const AttachFailed: Story = {
  parameters: { host: paneHost({ ok: false, error: 'refused' }) },
};
