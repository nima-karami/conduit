import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { terminalControl } from '../../../../../packages/client/terminal/terminal-control';
import { TerminalUnsent } from '../../../../../packages/client/terminal/terminal-unsent';

const kept = (sessionId: string, data: string) => () => {
  terminalControl.receive(sessionId, { t: 'unsent', data });
  return () => terminalControl.forgetUnsent(sessionId);
};

const meta = {
  title: 'Components/Agents/TerminalUnsent',
  component: TerminalUnsent,
  // It floats over the top of a terminal.
  decorators: [
    (Story) => (
      <div style={{ position: 'relative', width: '100%', minWidth: 340, height: 220 }}>
        <Story />
      </div>
    ),
  ],
  args: { sessionId: 'unsent', ended: false, ready: true, onSent: fn() },
  beforeEach: kept('unsent', 'git commit -m "wip"\r'),
} satisfies Meta<typeof TerminalUnsent>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Hidden: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('status')).toHaveTextContent('May not have arrived');
    await expect(canvas.queryByText(/git commit/)).toBeNull();
  },
};
export const Shown: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Show' }));
    await expect(canvas.getByText(/git commit/)).toBeVisible();
  },
};
export const Phone: Story = { ...Shown, globals: { viewport: { value: 'networkPhone' } } };
export const LongPaste: Story = {
  args: { sessionId: 'unsent-long' },
  beforeEach: kept('unsent-long', 'git commit and the rest of a long paste '.repeat(200)),
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Show' }));
    await expect(canvas.getByText('+6,000 more characters')).toBeVisible();
  },
};
export const Ended: Story = {
  args: { ended: true },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole('button', { name: 'Send again' })).toBeNull();
    await expect(canvas.getByRole('button', { name: 'Discard' })).toBeVisible();
  },
};
