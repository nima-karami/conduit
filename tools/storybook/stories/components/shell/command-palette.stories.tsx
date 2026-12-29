import { ChannelClosed } from '@conduit/protocol/network/channel';
import type { FindHit, FindReply } from '@conduit/workspace/contracts/find';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, within } from 'storybook/test';
import { LiveMark } from '../../../../../packages/client/agent-marks/live-mark';
import {
  CommandPalette,
  type PaletteSearch,
} from '../../../../../packages/client/navigation/command-palette';
import { NO_SEARCH } from '../../../../../packages/client/navigation/palette-search.testing';
import { LONG_TEXT } from '../../../fixtures/base';

const catalogue = {
  id: 'catalogue',
  title: 'docs/catalogue.md',
  titleIsPath: true,
  group: 'Files',
  run: fn(),
};
const meta = {
  title: 'Components/Shell/Command palette',
  component: CommandPalette,
  args: {
    items: [
      catalogue,
      {
        id: 'preview',
        title: 'Preview orchard catalogue',
        group: 'Sessions',
        current: true,
        icon: <LiveMark icon="claude" state="working" size={18} />,
        run: fn(),
      },
    ],
    recentItems: [catalogue],
    commandItems: [
      { id: 'settings', title: 'Open settings', group: 'Commands', combo: 'Ctrl + ,', run: fn() },
    ],
    search: NO_SEARCH,
    onClose: fn(),
  },
} satisfies Meta<typeof CommandPalette>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Recent: Story = {};
export const HungFromAppBar: Story = {
  decorators: [
    (Story) => (
      <>
        <header className="topbar" />
        <Story />
      </>
    ),
  ],
};
export const Matches: Story = { args: { initialQuery: 'catalogue' } };
export const Commands: Story = { args: { initialQuery: '>settings' } };
export const NoResults: Story = { args: { initialQuery: 'unmapped meadow' } };
export const LongTitle: Story = {
  args: {
    items: [{ ...catalogue, title: LONG_TEXT, titleIsPath: false }],
    initialQuery: 'design review',
  },
};
export const KeyboardNavigation: Story = {
  ...Matches,
  play: async ({ canvasElement }) => {
    const input = canvasElement.ownerDocument.body.querySelector('input');
    await expect(input).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}');
  },
};

export const NoHistory: Story = { args: { recentItems: [] } };
export const KeywordMatch: Story = {
  args: {
    initialQuery: '>preferences',
    commandItems: [
      {
        id: 'settings',
        title: 'Open settings',
        group: 'Commands',
        keywords: ['preferences'],
        run: fn(),
      },
    ],
  },
};

const inFile = { session: 'preview', root: '/orchard', path: '/orchard/src/harvest.ts' };
const line: FindHit = {
  ...inFile,
  kind: 'text',
  rel: 'src/harvest.ts',
  line: 12,
  column: 7,
  text: 'const retryLimit = 3;',
  at: [6, 11],
};
const printed: FindHit = {
  kind: 'terminal',
  session: 'preview',
  sameBelow: 0,
  text: 'retry 3 of 3 failed: connect ECONNREFUSED',
  at: [0, 5],
};
/** A machine that answers with `reply` once, or never. */
const answering =
  (reply?: (regex: boolean) => Partial<FindReply>): PaletteSearch['find'] =>
  (_machine, request) =>
    new Promise((resolve) => {
      if (reply && request.do === 'start')
        resolve({ hits: [], skipped: 0, ...reply(!!request.query.regex) });
    });
const searching = (extra: Partial<PaletteSearch> = {}): PaletteSearch => ({
  machines: [{ id: null, name: 'This computer', online: true }],
  agent: 'preview',
  find: answering(() => ({ hits: [line], end: 'all' })),
  openFile: fn(),
  openTerminal: fn(),
  openInFiles: fn(),
  ...extra,
});

export const NothingTyped: Story = { args: { search: searching() } };
export const OnlyASign: Story = { args: { initialQuery: '@', search: searching() } };
export const Waiting: Story = {
  args: { initialQuery: '#retry', search: searching({ find: answering() }) },
};
export const PartlyThere: Story = {
  args: {
    initialQuery: '$retry',
    search: searching({ find: answering(() => ({ hits: [printed] })) }),
  },
};
export const NothingFound: Story = {
  args: {
    initialQuery: '#unmapped',
    search: searching({ find: answering(() => ({ end: 'all' })) }),
  },
};
export const LimitReached: Story = {
  args: {
    initialQuery: '#retry',
    search: searching({ find: answering(() => ({ hits: [line], end: 'limit' })) }),
  },
};
export const MachineOffline: Story = {
  args: {
    initialQuery: '$retry',
    search: searching({
      machines: [
        { id: null, name: 'This computer', online: true },
        { id: '11111111-1111-4111-8111-111111111111', name: 'Build bench', online: false },
      ],
      find: answering(() => ({ hits: [printed], end: 'all' })),
    }),
  },
};
export const InvalidExpression: Story = {
  args: {
    initialQuery: '#retry(',
    search: searching({
      find: answering((regex) => (regex ? { end: 'invalid' } : { hits: [line], end: 'all' })),
    }),
  },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.click(await page.findByRole('button', { name: 'Regular expression' }));
    await page.findByText('Not a valid expression');
  },
};
export const NoAgentOpen: Story = {
  args: { initialQuery: '#retry', search: searching({ agent: undefined }) },
};
export const MachineNeedsUpdate: Story = {
  args: {
    initialQuery: '#retry',
    search: searching({
      find: () => Promise.reject(new ChannelClosed('machine_needs_update')),
    }),
  },
  play: async ({ canvasElement }) => {
    await within(canvasElement.ownerDocument.body).findByText(
      'Update Conduit on This computer to search it',
    );
  },
};
