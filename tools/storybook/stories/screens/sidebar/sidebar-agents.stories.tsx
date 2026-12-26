import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { App } from '../../../../../packages/client/app';
import { defaultSidebarUi } from '../../../../../packages/workspace/sidebar-state';
import { demoNetworkStore } from '../../../fixtures/network';
import { machineEntry } from '../../../fixtures/network-store';
import { demoMachine, filterSidebar, sideHost } from '../../../fixtures/screens-side';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Sidebar agents',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

const { machine_id: bench, machine: benchName } = demoMachine;
const withBench = () =>
  demoNetworkStore(
    'editor',
    [machineEntry({ id: bench, name: benchName })],
    [
      {
        machine: bench,
        session: 'bench-build',
        title: 'Check Linux packaging',
        space: null,
        harness: 'claude',
        state: 'working',
        openedBy: null,
        controller: null,
        access: 'owner',
        lastActivity: Date.parse('2026-01-15T09:59:00Z'),
      },
    ],
  );

export const Populated = {
  ...screenStory('sidebar-agents/populated', {
    host: sideHost(),
    settled: '.sidebar [data-sessionid$=":bench-build"]',
  }),
  args: { network: withBench() },
};

export const Empty = screenStory('sidebar-agents/empty', {
  host: sideHost({
    state: (base) => ({
      ...base,
      projects: [...base.projects, { id: 'drafts', name: 'Drafts', order: 2 }],
    }),
    sidebarUi: { ...defaultSidebarUi(), selection: { kind: 'space', projectId: 'drafts' } },
  }),
  settled: '.sidebar__scroll .emptystate',
});

export const FilteredToNothing = screenStory('sidebar-agents/filtered-to-nothing', {
  host: sideHost(),
  open: [filterSidebar('Search agents', 'Filter sessions', '.sidebar [data-sessionid]')],
  settled: '.agents__nomatch',
});

export const Grouped = {
  ...screenStory('sidebar-agents/grouped', {
    host: sideHost(),
    open: [
      async (page) => {
        const ui = within(page);
        // A story's pointer is not a real one, and the header draws its actions on hover or focus.
        (await ui.findByRole('button', { name: 'Agents view options' })).focus();
        await userEvent.keyboard('{Enter}');
        await userEvent.click(await ui.findByRole('menuitemradio', { name: 'By machine' }));
        await userEvent.keyboard('{Escape}');
      },
    ],
    settled: `[data-agent-group="machine:${bench}"]`,
  }),
  args: { network: withBench() },
};

export const HelperSessions = screenStory('sidebar-agents/helper-sessions', {
  host: sideHost(),
  settled: '.sidebar [data-sessionid="auth-checks"][aria-level="3"]',
});
