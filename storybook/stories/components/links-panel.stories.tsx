import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { DEFAULT_LINKS_VIEW } from '../../../src/sidebar-view';
import { LinksPanel } from '../../../webview/components/links-panel';
import { LONG_TEXT } from '../../fixtures/base';
import { guestConnection, guestInvite, machineConnection } from '../../fixtures/links';
import { controlled } from '../../lib/controlled';

const meta = {
  component: LinksPanel,
  title: 'Components/Links/Links panel',
  decorators: [
    (Story) => (
      <div className="sidebar" style={{ width: 264 }}>
        <Story />
      </div>
    ),
  ],
  render: controlled(LinksPanel, { value: 'view', onChange: 'onChangeView' }),
  args: {
    connections: [guestConnection, machineConnection],
    view: DEFAULT_LINKS_VIEW,
    pending: null,
    onChangeView: fn(),
    onAdd: fn(),
    onOpen: fn(),
    onResume: fn(),
    getMenu: fn(() => [{ label: 'Rename', onClick: fn() }]),
  },
} satisfies Meta<typeof LinksPanel>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Populated: Story = {};
export const Empty: Story = { args: { connections: [] } };
export const PendingInvite: Story = { args: { pending: guestInvite } };
export const LongOfflineMachine: Story = {
  args: {
    connections: [
      {
        ...machineConnection,
        name: LONG_TEXT,
        machine: { ...machineConnection.machine, state: 'down', machine: LONG_TEXT },
      },
    ],
  },
};
export const SearchNoResults: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Search links' }));
    const filter = canvas.getByRole('textbox', { name: 'Filter links' });
    await userEvent.type(filter, 'Not in this orchard');
    await expect(canvas.queryByRole('treeitem')).toBeNull();
  },
};
export const MachinesOnly: Story = { args: { view: { ...DEFAULT_LINKS_VIEW, show: 'machines' } } };
export const KeyboardFocus: Story = {
  play: async ({ canvas }) => {
    const guest = await canvas.findByRole('treeitem', { name: /Juniper studio/ });
    await userEvent.tab();
    await expect(await canvas.findByRole('button', { name: 'Search links' })).toHaveFocus();
    await userEvent.tab();
    await expect(await canvas.findByRole('button', { name: 'Add link' })).toHaveFocus();
    await userEvent.tab();
    await expect(await canvas.findByRole('button', { name: 'Links view' })).toHaveFocus();
    await userEvent.tab();
    await expect(guest).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}');
    await expect(await canvas.findByRole('treeitem', { name: /Orchard workshop/ })).toHaveFocus();
  },
};
