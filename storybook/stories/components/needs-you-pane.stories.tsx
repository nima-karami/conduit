import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { NeedsYouPane } from '../../../webview/components/needs-you-pane';
import { NO_FILTERS } from '../../../webview/request-view-model';
import { demoSessions } from '../../fixtures/base';
import { messageClock, requestList } from '../../fixtures/messages';

const meta = {
  title: 'Components/Messages/NeedsYouPane',
  component: NeedsYouPane,
  parameters: { layout: 'fullscreen' },

  args: {
    requests: requestList,
    sessions: demoSessions,
    spaceNames: new Map([['compass', 'Compass']]),
    sort: 'soonest',
    filters: NO_FILTERS,
    show: { age: true, machine: true, space: true },
    onClearFilters: fn(),
    menu: null,
    legendOpen: false,
    onCloseLegend: fn(),
    onOpen: fn(),
    onOpenTerminal: fn(),
    now: messageClock,
  },
} satisfies Meta<typeof NeedsYouPane>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Populated: Story = {};
export const Empty: Story = { args: { requests: { ...requestList, open: [], ended: [] } } };
export const Loading: Story = { args: { requests: null } };
export const History: Story = { args: { historySignal: 1 } };
export const Legend: Story = { args: { legendOpen: true } };
export const FilteredToNothing: Story = {
  args: { filters: { ...NO_FILTERS, machines: ['orchard-workshop'] } },
};
