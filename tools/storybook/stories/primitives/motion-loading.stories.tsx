import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, userEvent, waitFor } from 'storybook/test';
import { Loading } from '../../../../packages/client/motion/loading';

const NAMES = ['Checkout refactor', 'Payment tests', 'Cart page', 'Search index'];
const rows = NAMES.map((name) => (
  <div key={name} style={{ height: 40, padding: '0 16px', lineHeight: '40px' }}>
    {name}
  </div>
));

const meta = {
  title: 'Primitives/Motion loading',
  component: Loading,
  args: { ready: false, rows: 4, children: rows },
} satisfies Meta<typeof Loading>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Waiting: Story = {};
export const Ready: Story = { args: { ready: true } };

function Arriving() {
  const [ready, setReady] = useState(false);
  return (
    <>
      <button type="button" className="btn" onClick={() => setReady(true)}>
        Load
      </button>
      <Loading ready={ready} rows={4}>
        {rows}
      </Loading>
    </>
  );
}
/** The rows are uncovered over the bars, and the bars are gone after that. */
export const Arrives: Story = {
  render: () => <Arriving />,
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Load' }));
    await canvas.findByText(NAMES[0]);
    await waitFor(() => expect(canvasElement.querySelector('.bones')).toBeNull());
  },
};
