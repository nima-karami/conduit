import type { Meta, StoryObj } from '@storybook/react-vite';
import { useRef } from 'react';
import { MachineIconPicker } from '../../../../../packages/client/dashboard/machines/machine-icon-picker';

const meta = {
  title: 'Components/Dashboard/MachineIconPicker',
  component: MachineIconPicker,
  parameters: { layout: 'fullscreen' },
  args: {
    label: 'Change the icon of Mac',
    chosen: 'laptop',
    anchor: { left: 40, top: 40, right: 70, bottom: 70 },
    triggerRef: { current: null },
    onPick: () => {},
    onClose: () => {},
  },
  render: function Stage(args) {
    const trigger = useRef<HTMLButtonElement>(null);
    return <MachineIconPicker {...args} triggerRef={trigger} />;
  },
} satisfies Meta<typeof MachineIconPicker>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Chosen: Story = {};
