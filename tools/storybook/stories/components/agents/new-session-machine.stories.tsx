import type { Meta, StoryObj } from '@storybook/react-vite';
import { useArgs } from 'storybook/preview-api';
import { expect, fn, userEvent } from 'storybook/test';
import { NewSessionMachine } from '../../../../../packages/client/new-session/new-session-machine';
import { WORKSTATION } from '../../../fixtures/network-store';

const machine = { form: 'full', mine: true, online: true, agents: [] } as const;
const machines = [
  { ...machine, id: WORKSTATION, name: 'Workstation' },
  { ...machine, id: 'laptop', name: 'Laptop', online: false, unavailable: 'Offline' },
  { ...machine, id: 'mac', name: 'Mac', unavailable: 'Remote access is off' },
];

const meta = {
  title: 'Components/Agents/NewSessionMachine',
  component: NewSessionMachine,
  parameters: { layout: 'centered' },
  render: function MachineExample(args) {
    const [, updateArgs] = useArgs<typeof args>();
    return (
      <NewSessionMachine
        {...args}
        onChange={(selected) => {
          updateArgs({ selected });
          args.onChange(selected);
        }}
      />
    );
  },
  args: {
    machines,
    selected: null,
    here: true,
    disabled: false,
    onChange: fn(),
  },
} satisfies Meta<typeof NewSessionMachine>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Local: Story = {};
export const Linked: Story = { args: { selected: WORKSTATION } };
export const Unavailable: Story = { args: { selected: 'retired-workshop' } };
export const Disabled: Story = { args: { disabled: true } };
export const Open: Story = {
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
