import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { NothingMatches } from '../../../../../../packages/client/dashboard/people/table-parts';

const meta = {
  title: 'Components/Dashboard/People/NothingMatches',
  component: NothingMatches,
  parameters: { layout: 'padded' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const Default: Story = { render: () => <NothingMatches onClear={fn()} /> };
