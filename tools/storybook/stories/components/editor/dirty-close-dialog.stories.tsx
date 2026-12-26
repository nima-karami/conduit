import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, waitFor, within } from 'storybook/test';
import { DirtyCloseDialog } from '../../../../../packages/client/editor/dirty-close-dialog';
import { dirtyCloseCopy } from '../../../../../packages/workspace/quit-guard';

const first = {
  path: '/demo/compass/src/catalogue.ts',
  name: 'catalogue.ts',
  dir: 'src',
  tag: null,
};
const second = {
  path: '/demo/compass/docs/inventory-reconciliation-and-packing-shed-checklist.md',
  name: 'inventory-reconciliation-and-packing-shed-checklist.md',
  dir: 'docs',
  tag: 'failed',
  error: 'The folder is read-only.',
} as const;
const meta = {
  component: DirtyCloseDialog,
  title: 'Components/Editor/DirtyCloseDialog',
  parameters: { layout: 'fullscreen' },
  args: {
    copy: dirtyCloseCopy({ files: [first], running: 0, busy: 0, reason: 'sessionClose' }),
    phase: 'ready',
    status: null,
    onSaveAll: fn(),
    onDiscard: fn(),
    onCancel: fn(),
    onShown: fn(),
  },
} satisfies Meta<typeof DirtyCloseDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Unsaved: Story = {};
export const Saving: Story = { args: { phase: 'saving', status: 'Saving catalogue.ts…' } };
export const SaveFailed: Story = {
  args: {
    copy: dirtyCloseCopy({ files: [first, second], running: 2, busy: 1, reason: 'sessionMove' }),
    status: 'One file could not be saved.',
  },
};

export const GroupedQuit: Story = {
  args: {
    copy: dirtyCloseCopy({
      files: [
        { ...first, session: 'Catalogue review' },
        { ...second, session: 'Packing report' },
      ],
      grouped: true,
      running: 2,
      busy: 0,
      reason: 'quit',
    }),
  },
  play: async ({ canvasElement }) => {
    const preview = within(canvasElement.ownerDocument.body);
    const group = await preview.findByRole('list', { name: 'Catalogue review' });
    await waitFor(() => expect(group).toBeVisible());
  },
};
