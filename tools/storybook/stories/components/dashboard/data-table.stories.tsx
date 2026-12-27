import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { DataTable } from '../../../../../packages/client/dashboard/table/data-table';
import type { TableSort } from '../../../../../packages/client/dashboard/table/table-view';

type Id = 'name' | 'size';
const rows = ['one', 'two', 'three'].map((key, i) => ({ key, parent: null, depth: 0, size: i }));

function Example() {
  const [sort, setSort] = useState<TableSort<Id>>({ column: 'name', reversed: false });
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  return (
    <div className="dash__content" style={{ height: 320, overflow: 'auto', padding: 20 }}>
      <DataTable
        label="Files"
        first={{ id: 'name', label: 'Name', width: 246 }}
        columns={[{ id: 'size', label: 'Size', width: 100, descendingFirst: true }]}
        goes={['size']}
        sort={sort}
        onSort={setSort}
        groups={[{ id: 'all', label: 'All', rows }]}
        tree={false}
        folded={folded}
        onFold={(id) => setFolded((was) => new Set(was.has(id) ? [] : [id]))}
        onOpen={() => {}}
        onMenu={() => {}}
        drop={{ takes: () => false, drop: () => {} }}
        renderCell={(row) => <span>{row.size}</span>}
        renderRow={(row, attributes, { cells }) => (
          <div {...attributes} key={row.key} className="agent-row">
            <div role="rowheader" style={{ flex: 1, paddingInlineStart: 46 }}>
              {row.key}
            </div>
            {cells}
          </div>
        )}
      />
    </div>
  );
}

const meta = {
  title: 'Components/Dashboard/DataTable',
  component: DataTable,
  parameters: { layout: 'fullscreen' },
  render: () => <Example />,
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const Grouped: Story = {};
