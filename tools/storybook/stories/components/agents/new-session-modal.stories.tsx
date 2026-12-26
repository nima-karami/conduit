import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import {
  createFakeNetwork,
  demoDirectory,
  MACHINES,
  SPACES,
} from '../../../../../packages/client/dashboard/network.fake';
import {
  createFakeMachine,
  HOME,
} from '../../../../../packages/client/folder-browser/folder-calls.fake';
import type { NewSessionModalProps } from '../../../../../packages/client/new-session/new-session-modal';
import { NewSessionModal } from '../../../../../packages/client/new-session/new-session-modal';
import {
  demoAgents,
  demoHome,
  demoProjects,
  demoRepos,
  demoSessions,
} from '../../../fixtures/base';
import {
  createStoryStore,
  machineEntry,
  useMachineFolders,
  WORKSTATION,
  withNavigation,
  withStore,
} from '../../../fixtures/network-store';
import type { StoryHostSpec } from '../../../host/story-host';

const ctx: NewSessionModalProps['ctx'] = {
  active: demoSessions[0],
  sessions: demoSessions,
  projects: demoProjects,
  agents: demoAgents,
  repos: demoRepos,
  launchers: demoAgents.map(({ id }) => ({ id, kind: 'config', uses: 0 })),
  defaultAgentId: demoAgents[0].id,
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
  args: { prefill: { home: demoHome }, ctx, onClose: fn(), onStarted: fn() },
} satisfies Meta<typeof NewSessionModal>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Local: Story = {};
const shop = `${HOME}/work/shop`;
const onWorkstation = {
  decorators: [withStore(createStoryStore())],
  beforeEach: useMachineFolders(() => createFakeMachine({ last: shop })),
  args: { prefill: { machineId: WORKSTATION, agentId: 'codex', home: shop } },
} satisfies Story;
const workstationIs = (over: Parameters<typeof machineEntry>[0]): Story => ({
  ...onWorkstation,
  decorators: [withStore(createStoryStore([machineEntry(over)]))],
});

export const OtherMachine: Story = {
  ...onWorkstation,
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.type(
      await page.findByRole('textbox', { name: 'First message' }),
      'Write tests for the new payment step.',
    );
  },
};
export const Browsing: Story = {
  ...onWorkstation,
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.click(await page.findByRole('button', { name: 'Browse' }));
    await waitFor(() =>
      expect(page.getByRole('dialog', { name: 'Choose a folder' })).toBeVisible(),
    );
  },
};
export const Offline: Story = workstationIs({ online: false });
export const AgentNotInstalled: Story = {
  ...onWorkstation,
  decorators: [
    withNavigation,
    withStore(
      createStoryStore([
        machineEntry({
          agents: [{ cli: 'codex', state: 'not_installed', firstMessage: true, version: null }],
        }),
      ]),
    ),
  ],
};
export const RoleBrief: Story = {
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.click(await page.findByRole('button', { name: 'Role brief' }));
  },
};
export const SeveralFolders: Story = {
  args: { prefill: { home: demoHome, roots: ['/demo/compass-docs'] } },
};
export const MissingFolder: Story = { parameters: { host: launchHost(false) } };
export const ServerUnavailable: Story = { args: { serverConnected: false } };
const inSpace = (space: string, directory = demoDirectory): Story => ({
  ...onWorkstation,
  decorators: [withStore(createFakeNetwork({ directory }).store)],
  args: { prefill: { machineId: MACHINES.workstation, agentId: 'claude', home: shop, space } },
});
export const SharedSpace: Story = inSpace(SPACES.shop);
export const SpaceGone: Story = inSpace(SPACES.shop, { ...demoDirectory, spaces: [] });
export const MayHaveStarted: Story = {
  decorators: [withNavigation, withStore(createFakeNetwork().store)],
  parameters: {
    host: {
      on: {
        ...launchHost(true).on,
        openRepo({ requestId }, emit) {
          if (requestId === undefined) return;
          emit({
            type: 'openRepo:result',
            requestId,
            droppedRoots: [],
            checking: true,
          });
        },
      },
    } satisfies StoryHostSpec,
  },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.click(await page.findByRole('button', { name: 'Start' }));
    await expect(await page.findByRole('alert')).toHaveTextContent('may have started');
  },
};
/** What the board doesn't draw waits for the pointer, and the keyboard alone must still bring it up. */
export const QuietControlsByKeyboard: Story = {
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    for (const name of ['Role brief', 'Add folder']) {
      const control = await page.findByRole('button', { name });
      control.focus();
      await waitFor(() => expect(getComputedStyle(control).opacity).toBe('1'));
    }
  },
};
