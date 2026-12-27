import type { Meta, StoryObj } from '@storybook/react-vite';
import { useRef, useState } from 'react';
import { TableMotion } from '../../../../../packages/client/dashboard/table/table-motion';
import { IconChevron } from '../../../../../packages/client/icons';

const meta = {
  title: 'Components/Dashboard/TableMotion',
  component: TableMotion,
  parameters: { layout: 'padded' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

const GROUPS = [
  { key: 'shop', rows: ['Checkout refactor', 'Payment tests'] },
  { key: 'website', rows: ['Landing page', 'Docs'] },
];

function Table() {
  const body = useRef<HTMLDivElement>(null);
  const [folded, setFolded] = useState<readonly string[]>([]);
  const shown = GROUPS.flatMap(({ key, rows }) => [
    `group:${key}`,
    ...(folded.includes(key) ? [] : rows),
  ]);
  return (
    <div role="grid" aria-label="Agents" className="dtable">
      <TableMotion
        body={body}
        order={shown}
        folded={folded.join()}
        held={false}
        takes={() => false}
      />
      <div ref={body} role="rowgroup" className="dtable__body">
        {GROUPS.flatMap(({ key, rows }) => [
          <div
            key={key}
            role="row"
            tabIndex={-1}
            className="dtable__group"
            data-key={`group:${key}`}
            data-group={key}
          >
            <div role="rowheader" className="dtable__group-cell">
              <h2>
                <button
                  type="button"
                  className="dtable__fold"
                  aria-expanded={!folded.includes(key)}
                  onClick={() =>
                    setFolded((was) =>
                      was.includes(key) ? was.filter((one) => one !== key) : [...was, key],
                    )
                  }
                >
                  <IconChevron size={14} />
                  {key}
                </button>
              </h2>
            </div>
          </div>,
          ...(folded.includes(key)
            ? []
            : rows.map((name) => (
                <div key={name} role="row" tabIndex={-1} data-key={name} data-group={key}>
                  <span role="gridcell">{name}</span>
                </div>
              ))),
        ])}
      </div>
    </div>
  );
}

export const Default: Story = { render: () => <Table /> };
