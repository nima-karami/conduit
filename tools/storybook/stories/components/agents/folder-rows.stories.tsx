import type { Meta, StoryObj } from '@storybook/react-vite';
import { createRef } from 'react';
import { fn } from 'storybook/test';
import { HOME } from '../../../../../packages/client/folder-browser/folder-calls.fake';
import { FolderRows } from '../../../../../packages/client/folder-browser/folder-rows';
import '../../../../../packages/client/folder-browser/folder-browser.css';

const entries = [
  { name: 'shop', path: `${HOME}/work/shop`, access: 'ok' },
  { name: '日本語 notes', path: `${HOME}/work/日本語 notes`, access: 'ok' },
  { name: 'payroll', path: `${HOME}/work/payroll`, access: 'denied' },
] as const;
const meta = {
  title: 'Components/Agents/FolderRows',
  component: FolderRows,
  parameters: { layout: 'padded' },
  render: (args) => (
    <div className="fb" style={{ height: 200 }}>
      <FolderRows {...args} />
    </div>
  ),
  args: {
    listRef: createRef<HTMLDivElement>(),
    id: 'rows',
    entries,
    cursor: entries[0].path,
    selected: entries[0].path,
    details: new Map([[entries[0].path, { access: 'ok', branch: 'checkout-steps', agents: 1 }]]),
    located: false,
    listKey: 'work',
    busy: false,
    onSelect: fn(),
    onOpen: fn(),
    onVisible: fn(),
  },
} satisfies Meta<typeof FolderRows>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Rows: Story = {};
export const SearchResults: Story = { args: { located: true } };
