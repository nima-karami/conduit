import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn, userEvent, within } from 'storybook/test';
import { ConflictDialog } from '../../../../../packages/client/source-control/conflict-dialog';

const meta = {
  component: ConflictDialog,
  title: 'Components/Editor/ConflictDialog',
  parameters: { layout: 'fullscreen' },
  args: {
    prompt: { name: 'catalogue.ts', targetName: 'src', destIsDir: false, remaining: 0 },
    onResolve: fn(),
  },
} satisfies Meta<typeof ConflictDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

export const FileConflict: Story = {};
export const FolderConflict: Story = {
  args: {
    prompt: {
      name: 'orchard',
      targetName: 'release',
      destIsDir: true,
      destChildCount: 5,
      remaining: 0,
    },
  },
};
export const ApplyToAll: Story = {
  args: {
    prompt: {
      ...meta.args.prompt,
      name: 'orchard-catalogue-draft-for-inventory-reconciliation.ts',
      remaining: 3,
    },
  },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement.ownerDocument.body).getByRole('checkbox'));
  },
};
