import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import type { NewSessionFoldersProps } from '../../../../../packages/client/new-session/new-session-folders';
import { NewSessionFolders } from '../../../../../packages/client/new-session/new-session-folders';
import { demoHome, demoRepos } from '../../../fixtures/base';

const docs = '/demo/compass-docs';
const probes: NewSessionFoldersProps['probes'] = {
  [demoHome]: { exists: true, branch: 'main' },
  [docs]: { exists: true, branch: 'docs' },
};
const meta = {
  title: 'Components/Agents/NewSessionFolders',
  component: NewSessionFolders,
  parameters: { layout: 'centered' },

  args: {
    folders: [demoHome, docs],
    probes,
    repos: demoRepos,
    atCap: false,
    onAdd: fn(),
    onReplace: fn(),
    onRemove: fn(),
    onMakeHome: fn(),
  },
} satisfies Meta<typeof NewSessionFolders>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Populated: Story = {};
export const One: Story = { args: { folders: [demoHome] } };
export const Refused: Story = { args: { folders: [demoHome], error: 'compass is gone' } };
export const Empty: Story = { args: { folders: [], probes: {} } };
export const Probing: Story = { args: { probes: {} } };
export const Missing: Story = { args: { probes: { ...probes, [docs]: { exists: false } } } };
export const AtLimit: Story = {
  args: {
    atCap: true,
    folders: Array.from({ length: 8 }, (_, i) => `/demo/compass/workspace-${i + 1}`),
  },
};
export const Remote: Story = {
  args: {
    folders: [demoHome],
    onBrowseMachine: fn(),
  },
  play: async ({ canvas, args }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Browse' }));
    await expect(args.onBrowseMachine).toHaveBeenCalledWith('replace');
  },
};

export const AddFolder: Story = {
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /Add folder/ }));
    const preview = within(canvasElement.ownerDocument.body);
    const menu = await preview.findByRole('menu', { name: 'Add folder' });
    await waitFor(() => expect(menu).toBeVisible());
  },
};
