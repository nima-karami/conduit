import type { Meta, StoryObj } from '@storybook/react-vite';
import { TicketHeader } from '../../../webview/components/board-card-links';
import { LONG_TEXT } from '../../fixtures/base';

const meta = {
  title: 'Components/Plans/Ticket header',
  component: TicketHeader,
  args: { ticket: { key: 'ORC-42', source: 'Orchard tracker', status: 'In review' } },
  decorators: [
    (Story) => (
      <div style={{ width: 300 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof TicketHeader>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Linked: Story = {};
export const KeyOnly: Story = { args: { ticket: { key: 'ORC-42' } } };
export const NoTicket: Story = { args: { ticket: undefined } };
export const LongText: Story = {
  args: { ticket: { key: 'ORC-42', source: LONG_TEXT, status: 'In review' } },
};
export const StatusOnly: Story = { args: { ticket: { status: 'In review' } } };
export const SourceOnly: Story = { args: { ticket: { source: 'Orchard tracker' } } };
