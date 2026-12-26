import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fireEvent, screen, waitFor } from 'storybook/test';
import { AgentGroups } from '../../../../../packages/client/dashboard/agents/agent-groups';
import {
  createFakeNetwork,
  demoDirectory,
  MACHINES,
  withOffline,
} from '../../../../../packages/client/dashboard/network.fake';
import { agentSetupStatus } from '../../../fixtures/agents';
import { DashboardStage } from '../../../fixtures/dashboard';

const agents = { view: 'dashboard', section: 'agents' } as const;
const stage = (options?: Parameters<typeof createFakeNetwork>[0]) => () => (
  <DashboardStage network={createFakeNetwork(options)} at={agents} />
);

const meta = {
  title: 'Components/Dashboard/AgentGroups',
  component: AgentGroups,
  parameters: { layout: 'fullscreen' },
  render: stage(),
} satisfies Meta;
export default meta;
type Story = StoryObj;

const rowOf = (page: HTMLElement, title: string) =>
  waitFor(() => {
    const row = [...page.querySelectorAll<HTMLElement>('.agent-row')].find((el) =>
      el.textContent?.includes(title),
    );
    if (!row) throw new Error(`no agent ${title}`);
    return row;
  });

export const All: Story = {};
export const MachineOffline: Story = {
  render: stage({ directory: withOffline(demoDirectory, MACHINES.mac) }),
};
export const CloudOffline: Story = { render: stage({ status: 'offline' }) };
export const Loading: Story = { render: stage({ directory: null, status: 'loading' }) };
export const NoMachines: Story = {
  render: stage({ directory: { ...demoDirectory, sessions: [], spaces: [], machines: [] } }),
};
export const NoAgents: Story = {
  render: stage({ directory: { ...demoDirectory, sessions: [], spaces: [] } }),
};
export const EmptySpaces: Story = {
  render: stage({ directory: { ...demoDirectory, sessions: [] } }),
};
export const ManyAgents: Story = {
  render: stage({
    directory: {
      ...demoDirectory,
      sessions: Array.from({ length: 500 }, (_, i) => ({
        ...demoDirectory.sessions[i % demoDirectory.sessions.length],
        session: `s${i}`,
        title: `Agent ${i} with a name long enough to need cutting on a narrow screen`,
        openedBy: null,
      })),
    },
  }),
};
export const NothingMatches: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Search' }));
    await userEvent.keyboard('zzz');
    await expect(await canvas.findByText('Nothing matches')).toBeVisible();
  },
};
export const RowMenu: Story = {
  play: async ({ canvasElement }) => {
    await fireEvent.contextMenu(await rowOf(canvasElement, 'Payment tests'), {
      clientX: 420,
      clientY: 320,
    });
    await waitFor(() => expect(screen.getByRole('menuitem', { name: 'Stop' })).toBeVisible());
  },
};
let answerSetUp = () => {};
/** The program of this agent needs Conduit set up, which its machine says while the menu is open. */
export const RowMenuSetUp: Story = {
  parameters: {
    host: {
      bridge: {
        mcpSetup: {
          status: () =>
            new Promise((done) => {
              answerSetUp = () => done(agentSetupStatus);
            }),
        },
      },
    },
  },
  render: stage({ thisMachine: MACHINES.workstation }),
  play: async ({ canvasElement, userEvent }) => {
    const row = await rowOf(canvasElement, 'Payment tests');
    const bottom = window.innerHeight;
    await userEvent.pointer({
      target: row,
      keys: '[MouseRight]',
      coords: { x: 420, y: bottom - 4 },
    });
    const stop = await screen.findByRole('menuitem', { name: 'Stop' });
    await waitFor(() => expect(stop.getBoundingClientRect().bottom).toBeLessThan(bottom));
    const before = stop.getBoundingClientRect().top;
    answerSetUp();
    const setUp = await screen.findByRole('menuitem', { name: 'Set up Conduit MCP…' });
    await expect(stop.getBoundingClientRect().top).toBe(before);
    setUp.scrollIntoView({ block: 'nearest' });
    await waitFor(() => expect(setUp).toBeVisible());
  },
};
export const CancelledStop: Story = {
  play: async ({ canvasElement, userEvent }) => {
    const row = await rowOf(canvasElement, 'Payment tests');
    await userEvent.pointer({ target: row, keys: '[MouseRight]' });
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Stop' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(row).toHaveFocus());
  },
};
export const Renaming: Story = {
  play: async ({ canvasElement, userEvent }) => {
    await fireEvent.contextMenu(await rowOf(canvasElement, 'Payment tests'));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
    await expect(await screen.findByLabelText('Rename Payment tests')).toHaveFocus();
  },
};
