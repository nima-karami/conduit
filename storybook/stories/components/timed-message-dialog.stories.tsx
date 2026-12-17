import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn, userEvent, within } from 'storybook/test';
import { TimedMessageDialog } from '../../../webview/components/timed-message-dialog';
import { demoSessions, LONG_TEXT } from '../../fixtures/base';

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
    const input = within(canvasElement.ownerDocument.body).getByRole('textbox');
    await userEvent.clear(input);
    await userEvent.paste(LONG_TEXT);
  },
};
