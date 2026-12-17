import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import type { NewSessionModalProps } from '../../../webview/components/new-session-modal';
import { NewSessionModal } from '../../../webview/components/new-session-modal';
import { linkedMachines, previewMachine } from '../../fixtures/agents';
import { demoAgents, demoHome, demoProjects, demoRepos, demoSessions } from '../../fixtures/base';
import type { StoryHostSpec } from '../../host/story-host';

const ctx: NewSessionModalProps['ctx'] = {
  active: demoSessions[0],
  sessions: demoSessions,
  projects: demoProjects,
  agents: demoAgents,
  repos: demoRepos,
  launchers: demoAgents.map(({ id }) => ({ id, kind: 'config', uses: 0 })),
  defaultAgentId: demoAgents[0].id,
};
const remote: NonNullable<NewSessionModalProps['remote']> = {
  machines: linkedMachines,
  list: fn<NonNullable<NewSessionModalProps['remote']>['list']>(async (_machine, path) => ({
    op: 'folders',
    path: path ?? '/demo/orchard-preview',
    names: ['src', 'docs'],
    parent: null,
    truncated: false,
  })),
  startOn: fn<NonNullable<NewSessionModalProps['remote']>['startOn']>(async () => ({
    ok: false,
    error: 'peer_unreachable',
    message: 'The workshop is offline.',
  })),
  onStarted: fn(),
};
function launchHost(exists: boolean): StoryHostSpec {
  return {
    on: {
      'launchers:rescan'() {},
      'folder:probe'({ requestId, paths }, emit) {
        emit({
          type: 'folder:probeResult',
          requestId,
          results: paths.map((path) => ({ path, exists })),
        });
      },
      'brief:agentPreview'({ requestId }, emit) {
        emit({ type: 'brief:agentPreviewed', requestId, supported: false, has: false });
      },
      'launch:preview'({ requestId, home }, emit) {
        emit({
          type: 'launch:previewResult',
          requestId,
          cwd: home,
          display: 'codex --no-alt-screen',
          skippedAddDirRoots: [],
        });
      },
    },
  };
}
const meta = {
  title: 'Components/Agents/NewSessionModal',
  component: NewSessionModal,
  parameters: { layout: 'fullscreen', host: launchHost(true) },
  args: { prefill: { home: demoHome }, ctx, remote, onClose: fn(), onStarted: fn() },
} satisfies Meta<typeof NewSessionModal>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Local: Story = {};
export const Linked: Story = {
  args: { prefill: { machineId: previewMachine.id, home: '/demo/orchard-preview' } },
};
export const Offline: Story = { args: { prefill: { machineId: 'orchard-workshop' } } };
export const OlderPeer: Story = { args: { prefill: { machineId: 'orchard-archive' } } };
export const MissingFolder: Story = { parameters: { host: launchHost(false) } };
export const ServerUnavailable: Story = { args: { serverConnected: false } };
