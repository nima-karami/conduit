import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, userEvent } from 'storybook/test';
import { NeedsYouMenu } from '../../../../../packages/client/attention/needs-you-menu';
import {
  filterOptions,
  NO_FILTERS,
} from '../../../../../packages/client/requests/request-view-model';
import { requestList } from '../../../fixtures/messages';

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
    const name = 'Sort, filter and show';
    await userEvent.click(await canvas.findByRole('button', { name }));
    await expect(await screen.findByRole('menu', { name })).toBeVisible();
  },
};
export const MachineFilter: Story = {
  ...Open,
  args: { filters: { ...NO_FILTERS, machines: ['orchard-preview'] } },
};
