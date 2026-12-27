import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor } from 'storybook/test';
import { createFakeMachine } from '../../../../../packages/client/folder-browser/folder-calls.fake';
import { RemoteAddFolder } from '../../../../../packages/client/folder-browser/remote-add-folder';
import { qualify } from '../../../../../packages/workspace/contracts/machine-id';
import {
  createStoryStore,
  useMachineFolders,
  WORKSTATION,
  withStore,
} from '../../../fixtures/network-store';

const meta = {
  title: 'Components/Agents/RemoteAddFolder',
  component: RemoteAddFolder,
  parameters: { layout: 'fullscreen' },
  decorators: [withStore(createStoryStore())],
  beforeEach: useMachineFolders(createFakeMachine),
  args: { sessionId: qualify(WORKSTATION, 's1'), onAdded: fn(), onClose: fn() },
} satisfies Meta<typeof RemoteAddFolder>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Browse: Story = {};
export const Warning: Story = {
  play: async ({ canvasElement }) => {
    const page = canvasElement.ownerDocument.body;
    await waitFor(() => expect(page.querySelector('[data-name="api"]')).not.toBeNull());
    await userEvent.keyboard('api');
    await userEvent.click(page.querySelector('.fb__choose') as HTMLElement);
    await waitFor(() => expect(page.querySelector('.fb-confirm')).toBeVisible());
  },
};
export const Locate: Story = {
  ...Warning,
  args: { replacing: qualify(WORKSTATION, '/srv/work/old') },
};
