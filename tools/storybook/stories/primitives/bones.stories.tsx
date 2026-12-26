import type { Meta, StoryObj } from '@storybook/react-vite';
import { Bones } from '../../../../packages/client/motion/loading';

const meta = {
  title: 'Primitives/Bones',
  component: Bones,
  args: { rows: 6 },
} satisfies Meta<typeof Bones>;
export default meta;

export const Rows: StoryObj<typeof meta> = {};
