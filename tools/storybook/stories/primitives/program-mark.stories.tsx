import type { Meta, StoryObj } from '@storybook/react-vite';
import { ProgramMark } from '../../../../packages/client/agent-marks/live-mark';

/** A program that is named rather than running: New agent and a machine's programs. */
const meta = {
  title: 'Primitives/ProgramMark',
  component: ProgramMark,
  args: { icon: { type: 'kind', kind: 'claude' }, size: 24 },
} satisfies Meta<typeof ProgramMark>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Claude: Story = {};
export const Codex: Story = { args: { icon: { type: 'kind', kind: 'codex' } } };
export const Other: Story = { args: { icon: { type: 'kind', kind: 'gemini' } } };
