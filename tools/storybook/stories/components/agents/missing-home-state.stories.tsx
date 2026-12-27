import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { MissingHomeState } from '../../../../../packages/client/components/missing-home-state';
import { createFakeMachine } from '../../../../../packages/client/folder-browser/folder-calls.fake';
import { qualify } from '../../../../../packages/workspace/contracts/machine-id';
import { demoSessions } from '../../../fixtures/base';
import {
  createStoryStore,
  useMachineFolders,
  WORKSTATION,
  withStore,
} from '../../../fixtures/network-store';

const meta = {
  title: 'Components/Agents/MissingHomeState',
  component: MissingHomeState,
  parameters: { layout: 'centered' },
  decorators: [
    (Story) => (
      <div className="session-stale">
        <Story />
      </div>
    ),
  ],
  args: {
    session: { ...demoSessions[0], homeMissing: true, roots: ['/demo/compass-docs'] },
    onFixed: fn(),
  },
} satisfies Meta<typeof MissingHomeState>;
export default meta;
type Story = StoryObj<typeof meta>;

export const WithAttachedFolder: Story = {};
export const NoAttachedFolder: Story = { args: { session: { ...meta.args.session, roots: [] } } };
export const OnAnotherMachine: Story = {
  decorators: [withStore(createStoryStore())],
  args: {
    session: {
      ...meta.args.session,
      id: qualify(WORKSTATION, 's1'),
      home: qualify(WORKSTATION, '/srv/work/old'),
      roots: [qualify(WORKSTATION, '/srv/work/docs')],
    },
  },
};
export const LocateOnAnotherMachine: Story = {
  ...OnAnotherMachine,
  beforeEach: useMachineFolders(createFakeMachine),
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Locate…' }));
    const page = canvasElement.ownerDocument.body;
    await waitFor(() => expect(page.querySelector('[data-name="api"]')).not.toBeNull());
    await userEvent.click(page.querySelector('[data-name="api"]') as HTMLElement);
    await userEvent.click(page.querySelector('.fb__choose') as HTMLElement);
    await waitFor(() => expect(page.querySelector('.fb-confirm')).toBeVisible());
  },
};
