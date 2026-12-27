import type { Meta, StoryObj } from '@storybook/react-vite';
import { Library, List, Monitor, Users } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { expect, fn, userEvent, within } from 'storybook/test';
import { PersonMark } from '../../../../../packages/client/components/person-mark';
import {
  createFakeNetwork,
  demoDirectory,
} from '../../../../../packages/client/dashboard/network.fake';
import { DashboardFrame } from '../../../../../packages/client/shell/dashboard-frame';
import type { DashboardPlace } from '../../../../../packages/client/shell/navigation';
import {
  type Navigation,
  NavigationContext,
  NetworkStoreContext,
  type Section,
  type SectionId,
} from '../../../../../packages/client/shell/seams';
import { DashboardStage } from '../../../fixtures/dashboard';
import { demoNetworkStore, demoPeople } from '../../../fixtures/network';
import { atWindowSize } from '../../../fixtures/viewport';

const at = (section: SectionId, within?: string): DashboardPlace =>
  section === 'agents'
    ? { view: 'dashboard', section, space: within }
    : section === 'machines'
      ? { view: 'dashboard', section, machine: within }
      : { view: 'dashboard', section };

const CHANGES: DashboardPlace = { view: 'dashboard', section: 'library', page: 'changes' };

const rows = (count: number) => (
  <ul style={{ margin: 0, padding: '12px 24px', listStyle: 'none' }}>
    {Array.from({ length: count }, (_, i) => (
      <li key={i} style={{ padding: '12px 0', borderBottom: '1px solid var(--border)' }}>
        Agent {i + 1}
      </li>
    ))}
  </ul>
);

const agents: Section = {
  id: 'agents',
  icon: <List size={16} />,
  label: 'Agents',
  useNav: () => ({
    count: 7,
    children: [],
  }),
  useView(place) {
    const [text, change] = useState('');
    const [picked, setPicked] = useState<readonly string[]>([]);
    const [sort, pick] = useState('recent');
    const space = place.view === 'dashboard' && place.section === 'agents' && place.space;
    return {
      header: {
        title: space || 'Agents',
        search: { text, change },
        filter: {
          groups: [
            {
              id: 'machine',
              label: 'Machine',
              options: [
                { value: 'laptop', label: 'Laptop' },
                { value: 'workstation', label: 'Workstation' },
              ],
              picked,
            },
          ],
          change: (_, next) => setPicked(next),
          clear: () => setPicked([]),
        },
        sort: {
          value: sort,
          options: [
            { value: 'recent', label: 'Recent' },
            { value: 'name', label: 'Name' },
          ],
          pick,
        },
        add: { label: 'New agent', run: fn() },
        ...(space
          ? {
              people: demoPeople.map(({ id }) => id),
              share: fn(),
              menu: [{ label: 'Rename', onClick: fn() }],
            }
          : {}),
      },
      content: rows(space ? 4 : 40),
    };
  },
};
const plain = (id: SectionId, label: string, icon: ReactNode, count?: number): Section => ({
  id,
  icon,
  label,
  useNav: () => ({ count, children: [] }),
  useView: (place) => ({
    header: {
      title:
        place.view === 'dashboard' && place.section === 'machines' && place.machine
          ? place.machine
          : label,
    },
    content: rows(5),
  }),
});
const library: Section = {
  id: 'library',
  icon: <Library size={16} />,
  label: 'Library',
  useNav: () => ({ count: 2 }),
  useView: (place) => {
    const at = { view: 'dashboard', section: 'library' } as const;
    return {
      header: {
        title: 'Library',
        tabs: {
          selected:
            (place.view === 'dashboard' && 'page' in place && String(place.page)) || 'files',
          items: [
            { id: 'files', label: 'Files', place: at },
            { id: 'changes', label: 'Changes', count: 2, place: CHANGES },
            { id: 'history', label: 'History', place: { ...at, page: 'history' } },
            { id: 'machines', label: 'Machines', place: { ...at, page: 'machines' } },
            { id: 'friction', label: 'Friction', place: { ...at, page: 'friction' } },
          ],
        },
        search: { text: '', change: fn() },
        add: { label: 'Add', run: fn() },
      },
      content: rows(5),
    };
  },
};
const sections = [
  agents,
  plain('machines', 'Machines', <Monitor size={16} />, 5),
  plain('people', 'People', <Users size={16} />, 3),
  library,
];

function Frame({ start }: { start: DashboardPlace }) {
  const [trail, setTrail] = useState<readonly DashboardPlace[]>([start]);
  const [store] = useState(demoNetworkStore);
  const place = trail.at(-1) ?? start;
  const navigation = useMemo<Navigation>(
    () => ({
      place,
      go: (to) => to.view === 'dashboard' && setTrail((t) => [...t, to]),
      back: () => setTrail((t) => (t.length > 1 ? t.slice(0, -1) : t)),
      forward: () => {},
    }),
    [place],
  );
  return (
    <NetworkStoreContext value={store}>
      <NavigationContext value={navigation}>
        <div className="shell">
          <div className="views">
            <DashboardFrame
              place={place}
              shown
              sections={sections}
              tools={{ needsYou: null, you: <PersonMark person={demoPeople[0]} /> }}
            />
          </div>
        </div>
      </NavigationContext>
    </NetworkStoreContext>
  );
}

const meta = {
  title: 'Components/Shell/DashboardFrame',
  component: DashboardFrame,
  parameters: { layout: 'fullscreen' },
  args: { place: at('agents'), shown: true, tools: { needsYou: null, you: null } },
  render: ({ place }) => <Frame start={place} />,
} satisfies Meta<typeof DashboardFrame>;
export default meta;
type Story = StoryObj<typeof meta>;

export const AllAgents: Story = {
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(page.getByRole('button', { name: 'Filter' }));
    await userEvent.click(
      await within(canvasElement.ownerDocument.body).findByRole('menuitemcheckbox', {
        name: 'Laptop',
      }),
    );
    await userEvent.keyboard('{Escape}');
    await expect(page.getByRole('button', { name: 'Filter, on' })).toHaveFocus();
  },
};
export const OneSpace: Story = { args: { place: at('agents', 'shop') } };
export const OneMachine: Story = { args: { place: at('machines', 'Laptop') } };
export const NarrowNavigationOpen: Story = {
  beforeEach: atWindowSize('narrow'),
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Sections' }));
    await expect(canvas.getByRole('navigation')).toBeVisible();
  },
};
export const Phone: Story = {
  beforeEach: atWindowSize('phone'),
  args: { place: CHANGES },
  render: ({ place }) => (
    <div style={{ width: 390, height: 844, display: 'flex' }}>
      <Frame start={place} />
    </div>
  ),
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('heading', { name: 'Library' })).toBeVisible();
    await expect(await canvas.findByRole('tab', { name: 'Changes (2)' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  },
};
export const LibraryTabs: Story = {
  args: { place: CHANGES },
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('tab', { name: 'History' }));
    await expect(canvas.getByRole('tab', { name: 'History' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(canvas.getByRole('heading', { name: 'Library' })).toBeVisible();
  },
};
export const LibraryTabsNarrow: Story = {
  beforeEach: atWindowSize('narrow'),
  args: { place: CHANGES },
};
/** All there is of Editor on a phone while no agent is picked. */
export const PhoneNoAgents: Story = {
  beforeEach: atWindowSize('phone'),
  render: () => (
    <div style={{ width: 390, height: 844 }}>
      <DashboardStage
        network={createFakeNetwork({
          directory: { ...demoDirectory, sessions: [], spaces: [] },
        })}
        at={at('agents')}
      />
    </div>
  ),
  play: async ({ canvas }) => expect(await canvas.findByText('No agents yet')).toBeVisible(),
};
