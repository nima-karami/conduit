import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn, userEvent } from 'storybook/test';
import { NeedsYouMenu } from '../../../webview/components/needs-you-menu';
import { filterOptions, NO_FILTERS } from '../../../webview/request-view-model';
import { requestList } from '../../fixtures/messages';

const meta = {
  title: 'Components/Messages/NeedsYouMenu',
  component: NeedsYouMenu,
  parameters: { layout: 'centered' },

  args: {
    sort: 'soonest',
    filters: NO_FILTERS,
    options: filterOptions(requestList.open, { sessions: new Map(), spaces: new Map() }),
    show: { age: true, machine: true, space: true },
    onSort: fn(),
    onFilters: fn(),
    onShow: fn(),
    onLegend: fn(),
  },
} satisfies Meta<typeof NeedsYouMenu>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Closed: Story = {};
export const Open: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button'));
  },
};
export const MachineFilter: Story = {
  ...Open,
  args: { filters: { ...NO_FILTERS, machines: ['orchard-preview'] } },
};
