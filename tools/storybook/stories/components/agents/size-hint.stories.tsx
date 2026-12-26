import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn } from 'storybook/test';
import { SizeHint } from '../../../../../packages/client/terminal/size-hint';
import { previewMachine } from '../../../fixtures/agents';

const meta = {
  title: 'Components/Agents/SizeHint',
  component: SizeHint,
  parameters: { layout: 'centered' },
  args: { owner: { owner: 'other', name: previewMachine.name }, onClaim: fn() },
} satisfies Meta<typeof SizeHint>;
export default meta;
type Story = StoryObj<typeof meta>;

export const NamedOwner: Story = {};
export const UnknownOwner: Story = { args: { owner: { owner: 'other', name: null } } };
export const ClaimFocused: Story = {
  play: async ({ canvas }) => {
    const claim = await canvas.findByRole('button', { name: 'Use this size' });
    claim.focus();
    await expect(claim).toHaveFocus();
  },
};
