import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, within } from 'storybook/test';
import { TimedMessageDialog } from '../../../../../packages/client/messages/timed-message-dialog';
import { demoSessions, LONG_TEXT } from '../../../fixtures/base';

const meta = {
  title: 'Components/Agents/TimedMessageDialog',
  component: TimedMessageDialog,
  parameters: { layout: 'fullscreen' },

  args: { session: demoSessions[0], onClose: fn(), requestConfirm: fn() },
} satisfies Meta<typeof TimedMessageDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Schedule: Story = {};
export const LongMessage: Story = {
  play: async ({ canvasElement }) => {
    const preview = within(canvasElement.ownerDocument.body);
    const input = await preview.findByRole('textbox', { name: 'Message' });
    await userEvent.clear(input);
    await userEvent.paste(LONG_TEXT);
    await expect(input).toHaveValue(LONG_TEXT);
  },
};
