import type { Meta, StoryObj } from '@storybook/react-vite';
import { type ComponentProps, useState } from 'react';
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
function OpensFromButton(args: ComponentProps<typeof TimedMessageDialog>) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="btn" onClick={() => setOpen(true)}>
        Timed messages
      </button>
      {open && <TimedMessageDialog {...args} onClose={() => setOpen(false)} />}
    </>
  );
}

export const MaybeNotDelivered: Story = {
  render: (args) => <OpensFromButton {...args} />,
  parameters: {
    layout: 'centered',
    host: {
      messages: [
        {
          type: 'timer:state',
          offer: null,
          schedules: [
            {
              id: 'interrupted',
              sessionId: demoSessions[0].id,
              message: 'Run the tests again and fix what fails',
              kind: 'once',
              nextAt: Date.parse('2026-01-15T10:10:00Z'),
              maxRepeats: 1,
              firedCount: 0,
              state: 'done',
              origin: 'manual',
              createdAt: Date.parse('2026-01-15T09:55:00Z'),
              lastFire: {
                at: Date.parse('2026-01-15T10:10:00Z'),
                late: false,
                delivered: false,
                reason: 'unconfirmed',
              },
            },
          ],
        },
      ],
    },
  },
  play: async ({ canvasElement }) => {
    const preview = within(canvasElement.ownerDocument.body);
    await userEvent.click(preview.getByRole('button', { name: 'Timed messages' }));
    await expect(await preview.findByText('Maybe not delivered')).toBeVisible();
    await expect(preview.getByRole('button', { name: 'Send again' })).toBeInTheDocument();
  },
};
