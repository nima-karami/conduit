import type { Meta, StoryObj } from '@storybook/react-vite';
import { useArgs } from 'storybook/preview-api';
import { fn } from 'storybook/test';
import { NewSessionMachine } from '../../../webview/components/new-session-machine';
import { linkedMachines, previewMachine } from '../../fixtures/agents';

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
  args: { machines: linkedMachines, selected: null, disabled: false, onChange: fn() },
} satisfies Meta<typeof NewSessionMachine>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Local: Story = {};
export const Linked: Story = { args: { selected: previewMachine.id } };
export const Unavailable: Story = { args: { selected: 'retired-workshop' } };
export const Disabled: Story = { args: { disabled: true } };
export const NoMachines: Story = { args: { machines: [] } };
export const Focused: Story = {
  play: async ({ canvas }) => {
    canvas.getByRole('combobox').focus();
  },
};
