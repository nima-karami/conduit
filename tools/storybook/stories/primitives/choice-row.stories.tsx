import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { ChoiceRow } from '../../../../packages/client/components/choice-row';
import { LONG_TEXT } from '../../fixtures/base';

const meta = {
  title: 'Primitives/ChoiceRow',
  component: ChoiceRow,
  parameters: { layout: 'centered' },

  args: {
    title: 'Review changes',
    description: 'Compare the current branch with main.',
    onClick: fn(),
  },
} satisfies Meta<typeof ChoiceRow>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const LongText: Story = { args: { title: LONG_TEXT, description: LONG_TEXT } };
export const Focused: Story = {
  play: async ({ canvas }) => {
    canvas.getByRole('button').focus();
  },
};
