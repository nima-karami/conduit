import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn } from 'storybook/test';
import { NeedsYouPane } from '../../../../../packages/client/attention/needs-you-pane';
import { NO_FILTERS } from '../../../../../packages/client/requests/request-view-model';
import { demoSessions } from '../../../fixtures/base';
import { messageClock, requestList } from '../../../fixtures/messages';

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
export const CloudUnreachable: Story = {
  args: {
    requests: { ...requestList, open: [], ended: [] },
    unknown: 'Can’t reach Conduit Cloud.',
  },
};
export const Loading: Story = { args: { requests: null } };
export const History: Story = { args: { historySignal: 1 } };
export const Legend: Story = { args: { legendOpen: true } };
export const FilteredToNothing: Story = {
  args: { filters: { ...NO_FILTERS, machines: ['orchard-workshop'] } },
};

export const TerminalAttention: Story = {
  args: {
    requests: {
      ...requestList,
      open: [
        {
          ...requestList.open[0],
          kind: 'attend',
          title: 'Check the running catalogue import',
          body: 'The import paused before publishing the updated inventory.',
        },
      ],
    },
  },
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByText('The import paused before publishing the updated inventory.'),
    ).toBeVisible();
  },
};
