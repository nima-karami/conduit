import type { Meta } from '@storybook/react-vite';
import { SpaceMark } from '../../../../../packages/client/dashboard/agents/space-mark';
import '../../../../../packages/client/dashboard/agents/agents.css';

const meta = {
  title: 'Components/Dashboard/SpaceMark',
  component: SpaceMark,
  args: { name: 'shop' },
} satisfies Meta<typeof SpaceMark>;
export default meta;

export const Letter = {};
export const NotLatin = { args: { name: 'магазин' } };
