import type { Meta, StoryObj } from '@storybook/react-vite';
import { MachineIcon } from '../../../../../packages/client/dashboard/machines/machine-icon';
import { demoDirectory } from '../../../../../packages/client/dashboard/network.fake';

const [full, lite, , , locked] = demoDirectory.machines;
const meta = {
  title: 'Components/Dashboard/MachineIcon',
  component: MachineIcon,
  parameters: { layout: 'centered' },
  args: { machine: full },
} satisfies Meta<typeof MachineIcon>;
export default meta;
type Story = StoryObj<typeof meta>;

export const WithTheApp: Story = {};
export const Lite: Story = { args: { machine: lite } };
export const Locked: Story = { args: { machine: locked } };
