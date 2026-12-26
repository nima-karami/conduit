import type { Meta, StoryObj } from '@storybook/react-vite';
import { useArgs } from 'storybook/preview-api';
import { expect, fn, userEvent } from 'storybook/test';
import { createFakeNetwork } from '../../../../../packages/client/dashboard/network.fake';
import {
  type MachineRow,
  NewSessionMachine,
} from '../../../../../packages/client/new-session/new-session-machine';
import { NetworkStoreContext } from '../../../../../packages/client/shell/seams';
import { WORKSTATION } from '../../../fixtures/network-store';

const GB = 1024 ** 3;
const row = (id: string, name: string, over: Partial<MachineRow> = {}): MachineRow => ({
  id,
  name,
  factsId: id,
  form: 'full',
  load: null,
  capacity: null,
  running: 0,
  eligible: over.reason === undefined,
  ...over,
});
const measured = (processor: number): Partial<MachineRow> => ({
  capacity: { processors: 8, memory: 32 * GB, arch: 'x64' },
  load: {
    processor,
    processorRecent: processor,
    memoryUsed: 8 * GB,
    memoryTotal: 32 * GB,
    starting: 0,
  },
});
const rows = [
  row('mac', 'Mac', measured(9)),
  row(WORKSTATION, 'Workstation', measured(62)),
  row('build', 'Build server', { form: 'lite', ...measured(94) }),
  row('old', 'Old laptop'),
  row('bench', 'Test bench', { reason: 'No Claude Code' }),
  row('home', 'Home server', { reason: 'Offline' }),
];
const network = createFakeNetwork({
  cloud: () => ({
    ok: true,
    value: {
      machines: rows.map(({ id, load, capacity }) => ({
        id,
        added: null,
        icon: null,
        capacity,
        load,
      })),
    },
  }),
});

const meta = {
  title: 'Components/Agents/NewSessionMachine',
  component: NewSessionMachine,
  parameters: { layout: 'centered' },
  decorators: [
    (Story) => (
      <NetworkStoreContext value={network.store}>
        <div style={{ width: 466 }}>
          <Story />
        </div>
      </NetworkStoreContext>
    ),
  ],
  render: function MachineExample(args) {
    const [, updateArgs] = useArgs<typeof args>();
    return (
      <NewSessionMachine
        {...args}
        onChange={(selected) => {
          updateArgs({ selected, freest: false });
          args.onChange(selected);
        }}
        onFreest={() => {
          updateArgs({ freest: true, selected: 'mac' });
          args.onFreest();
        }}
      />
    );
  },
  args: {
    rows,
    selected: WORKSTATION,
    freest: false,
    pick: 'Mac',
    disabled: false,
    onChange: fn(),
    onFreest: fn(),
  },
} satisfies Meta<typeof NewSessionMachine>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Linked: Story = {};
export const Freest: Story = { args: { freest: true, selected: 'mac' } };
export const Unavailable: Story = { args: { selected: 'retired-workshop' } };
export const Disabled: Story = { args: { disabled: true } };
export const Open: Story = {
  args: { freest: true, selected: 'mac' },
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Machine' }));
  },
};
export const Focused: Story = {
  play: async ({ canvas }) => {
    const machine = await canvas.findByRole('button', { name: 'Machine' });
    machine.focus();
    await expect(machine).toHaveFocus();
  },
};
