import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fireEvent, screen, waitFor } from 'storybook/test';
import { AgentTable } from '../../../../../packages/client/dashboard/agents/agent-table';
import {
  createFakeNetwork,
  demoDirectory,
  MACHINES,
  withOffline,
} from '../../../../../packages/client/dashboard/network.fake';
import { agentSetupStatus } from '../../../fixtures/agents';
import { DashboardStage } from '../../../fixtures/dashboard';

const agents = { view: 'dashboard', section: 'agents' } as const;
const MINUTES: Record<string, number> = {
  checkout: 4,
  payment: 1,
  cart: 2,
  search: 9,
  deploy: 6,
  cleanup: 12,
  docs: 180,
};
const aged = {
  ...demoDirectory,
  sessions: demoDirectory.sessions.map((entry) => ({
    ...entry,
    lastActivity: Date.now() - MINUTES[entry.session] * 60_000,
  })),
};
const stage = (options?: Parameters<typeof createFakeNetwork>[0]) => () => (
  <DashboardStage network={createFakeNetwork({ directory: aged, ...options })} at={agents} />
);

const meta = {
  title: 'Components/Dashboard/AgentTable',
  component: AgentTable,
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
const pick = async (
  canvas: Parameters<NonNullable<Story['play']>>[0]['canvas'],
  userEvent: Parameters<NonNullable<Story['play']>>[0]['userEvent'],
  group: string,
) => {
  localStorage.removeItem('conduit.agents.view');
  await userEvent.click(await canvas.findByRole('button', { name: 'Sort and group' }));
  // Sort comes first and has some of the same words.
  const [choice] = (await screen.findAllByRole('menuitemradio', { name: group })).slice(-1);
  await userEvent.click(choice);
};
export const BySpace: Story = {
  play: ({ canvas, userEvent }) => pick(canvas, userEvent, 'Space'),
};
export const ByLead: Story = {
  play: ({ canvas, userEvent }) => pick(canvas, userEvent, 'Parent'),
};
export const ColumnsMenu: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'More' }));
    await expect(await screen.findByRole('menuitemcheckbox', { name: 'Program' })).toBeVisible();
  },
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
