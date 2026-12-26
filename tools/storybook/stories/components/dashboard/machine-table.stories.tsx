import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fireEvent, screen, waitFor } from 'storybook/test';
import { createFakeMachineCalls } from '../../../../../packages/client/dashboard/machines/machine-calls.fake';
import {
  cloudWithFacts,
  facts,
  load,
} from '../../../../../packages/client/dashboard/machines/machine-facts.fake';
import { MachineTable } from '../../../../../packages/client/dashboard/machines/machine-table';
import {
  type CloudReply,
  createFakeNetwork,
  demoCloud,
  demoDirectory,
  MACHINES,
  PEOPLE,
  withOffline,
} from '../../../../../packages/client/dashboard/network.fake';
import type { MachineFacts } from '../../../../../packages/protocol/network/machine-facts';
import { DashboardStage } from '../../../fixtures/dashboard';
import { useMachineCalls } from '../../../fixtures/network-store';

const machines = { view: 'dashboard', section: 'machines' } as const;
const known = [
  facts(MACHINES.laptop, { load: load(40, 14, 32), days: 300 }),
  facts(MACHINES.workstation, { load: load(96, 58, 64), days: 420 }),
  facts(MACHINES.mac, { load: load(6, 9, 24), days: 45, icon: 'laptop' }),
  facts(MACHINES.sams, { load: load(47, 11, 16), days: 90 }),
];
const cloud = cloudWithFacts(known);
type Options = Parameters<typeof createFakeNetwork>[0];
const stage = (options?: Options) => () => (
  <DashboardStage network={createFakeNetwork({ cloud, ...options })} at={machines} />
);
const asked: CloudReply = (route, request) =>
  route === 'GET access-requests'
    ? {
        ok: true,
        value: [
          { id: 'r1', from: PEOPLE.alex, on: { kind: 'machine', id: MACHINES.build }, at: 0 },
        ],
      }
    : demoCloud(route, request);

/** The ten machines of the approved design. */
function designed() {
  const rows = [
    ['Workstation', 'server', 'cxo', load(62, 41, 128), 6, 420],
    ['Laptop', 'laptop', 'cx', load(40, 14, 32), 2, 300],
    ['Mac', 'laptop', 'cX', load(6, 9, 24), 1, 45],
    ['Build server', 'server', 'co', load(96, 58, 64), 4, 210],
    ['Test bench', 'lab', 'xo', load(3, 3, 16), 0, 90],
    ['Studio desktop', 'monitor', 'cx', load(18, 18, 64), 1, 160],
    ['Cloud 1', 'cloud', 'c', load(15, 2, 8), 1, 30],
    ['Cloud 2', 'cloud', 'C', load(2, 1, 8), 0, 30],
    ['Home server', 'home', 'cxo', null, 0, 510],
    ['Sam’s laptop', 'laptop', 'cx', load(47, 11, 16), 1, 90],
  ] as const;
  const clis = { c: 'claude', x: 'codex', o: 'opencode' } as const;
  const [template] = demoDirectory.machines;
  const [session] = demoDirectory.sessions;
  const said: MachineFacts[] = [];
  const list = rows.map(([name, icon, programs, numbers, , days], i) => {
    const id = `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`;
    said.push(facts(id, { icon, load: numbers, days }));
    const shared = name === 'Sam’s laptop';
    return {
      ...template,
      id,
      name,
      owner: shared ? PEOPLE.sam : PEOPLE.alex,
      access: shared ? 'control' : 'owner',
      online: numbers !== null,
      agents: [...programs].map((letter) => ({
        cli: clis[letter.toLowerCase() as keyof typeof clis],
        state: letter === letter.toLowerCase() ? 'ready' : 'not_signed_in',
        firstMessage: true,
        version: null,
      })),
    } as typeof template;
  });
  const sessions = rows.flatMap(([, , , , running], i) =>
    Array.from({ length: running }, (_, n) => ({
      ...session,
      machine: list[i].id,
      session: `d${i}-${n}`,
    })),
  );
  return {
    directory: { ...demoDirectory, machines: list, sessions, connections: [] },
    cloud: cloudWithFacts(said),
  };
}

const meta = {
  title: 'Components/Dashboard/MachineTable',
  component: MachineTable,
  parameters: { layout: 'fullscreen' },
  beforeEach: [
    useMachineCalls(createFakeMachineCalls),
    () => localStorage.removeItem('conduit.machines.view'),
  ],
  render: stage(),
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const All: Story = {};
export const Designed: Story = { render: stage(designed()) };
export const Offline: Story = {
  render: stage({ directory: withOffline(demoDirectory, MACHINES.mac, MACHINES.sams) }),
};
export const Asked: Story = { render: stage({ cloud: asked }) };
export const OldCloud: Story = { render: stage({ cloud: demoCloud }) };
export const CloudOffline: Story = { render: stage({ status: 'offline' }) };
export const Loading: Story = { render: stage({ directory: null, status: 'loading' }) };
export const NoMachines: Story = {
  render: stage({ directory: { ...demoDirectory, machines: [], sessions: [] } }),
};
export const ManyMachines: Story = {
  render: stage({
    directory: {
      ...demoDirectory,
      machines: Array.from({ length: 200 }, (_, i) => ({
        ...demoDirectory.machines[0],
        id: `00000000-0000-4000-8000-000000001${String(i).padStart(3, '0')}`,
        name: `Machine ${i} with a name long enough to need cutting on a narrow screen`,
      })),
    },
  }),
};

type Play = Parameters<NonNullable<Story['play']>>[0];
const press = async ({ canvas, userEvent }: Play, name: string) =>
  userEvent.click(await canvas.findByRole('button', { name }));

export const ByState: Story = {
  render: stage(designed()),
  play: async (context) => {
    await press(context, 'Group');
    await context.userEvent.click(await screen.findByRole('menuitemradio', { name: 'State' }));
  },
};
export const ColumnsMenu: Story = {
  play: async (context) => {
    await press(context, 'More');
    await expect(await screen.findByRole('menuitemcheckbox', { name: 'System' })).toBeVisible();
  },
};
export const RowMenu: Story = {
  render: stage(designed()),
  play: async (context) => {
    await press(context, 'More for Mac');
    await expect(await screen.findByRole('menuitem', { name: 'Change icon' })).toBeVisible();
  },
};
export const ContextMenuOnRow: Story = {
  play: async ({ canvas }) => {
    const row = await canvas.findByRole('button', { name: 'Rename Mac' });
    await fireEvent.contextMenu(row, { clientX: 420, clientY: 240 });
    await expect(await screen.findByRole('menuitem', { name: 'Remove' })).toBeVisible();
  },
};
export const Icons: Story = {
  render: stage(designed()),
  play: async (context) => {
    await press(context, 'Change the icon of Mac');
    await waitFor(() =>
      expect(screen.getByRole('menuitemradio', { name: 'Laptop' })).toHaveFocus(),
    );
  },
};
export const Renaming: Story = {
  play: async (context) => {
    await press(context, 'Rename Mac');
    await expect(await context.canvas.findByRole('textbox', { name: 'Rename Mac' })).toHaveFocus();
  },
};
export const Removing: Story = {
  play: async (context) => {
    await press(context, 'More for Mac');
    await context.userEvent.click(await screen.findByRole('menuitem', { name: 'Remove' }));
    await expect(await screen.findByRole('alertdialog')).toBeVisible();
  },
};
export const NothingMatches: Story = {
  play: async (context) => {
    await press(context, 'More');
    await context.userEvent.click(await screen.findByRole('menuitem', { name: 'Search' }));
    await context.userEvent.keyboard('zzz');
    await expect(await context.canvas.findByText('Nothing matches')).toBeVisible();
  },
};
