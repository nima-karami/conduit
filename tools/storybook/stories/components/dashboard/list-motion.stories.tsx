import type { Meta, StoryObj } from '@storybook/react-vite';
import { useRef, useState } from 'react';
import { removingRow } from '../../../../../packages/client/components/row-removal';
import { ListMotion } from '../../../../../packages/client/dashboard/table/table-motion';

const meta = {
  title: 'Components/Dashboard/ListMotion',
  component: ListMotion,
  parameters: { layout: 'padded' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

function List() {
  const list = useRef<HTMLDivElement>(null);
  const [names, setNames] = useState(['Checkout refactor', 'Payment tests', 'Landing page']);
  return (
    <div ref={list}>
      <ListMotion list={list} order={names} />
      {names.map((name) => (
        <div key={name} data-key={name}>
          <button
            type="button"
            className="btn"
            onClick={() => {
              removingRow(name);
              setNames((was) => was.filter((one) => one !== name));
            }}
          >
            End {name}
          </button>
        </div>
      ))}
    </div>
  );
}

export const Default: Story = { render: () => <List /> };
