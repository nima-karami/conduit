import type { Meta, StoryObj } from '@storybook/react-vite';
import { TravellingRow } from '../../../../../packages/client/dashboard/agents/travelling-row';

/** Only its element: what a row looks like is the list's. */
const meta = {
  title: 'Components/Dashboard/TravellingRow',
  component: TravellingRow,
  args: { agent: 'one', children: 'Checkout refactor' },
} satisfies Meta<typeof TravellingRow>;
export default meta;

export const Row: StoryObj<typeof meta> = {};
