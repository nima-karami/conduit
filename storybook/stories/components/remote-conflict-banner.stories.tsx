import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor } from 'storybook/test';
import { RemoteConflictBanner } from '../../../webview/components/remote-conflict-banner';
import { reviewDiff } from '../../fixtures/review';
import { workshop } from '../../fixtures/settings-machines';

const meta = {
  component: RemoteConflictBanner,
  title: 'Components/Links/Remote conflict banner',
  decorators: [
    (Story) => (
      <div className="docpanel" style={{ height: 540, display: 'flex', flexDirection: 'column' }}>
        <Story />
      </div>
    ),
  ],
  args: {
    bufferKey: 'orchard-remote-auth',
    path: reviewDiff.path,
    machineName: workshop.name,
    conflict: 'changed',
    bufferText: () => reviewDiff.work,
  },
} satisfies Meta<typeof RemoteConflictBanner>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Changed: Story = {};
export const Deleted: Story = { args: { conflict: 'deleted' } };
export const DeletedWithDiff: Story = {
  ...Deleted,
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Show diff' }));
    await waitFor(() => expect(canvasElement.querySelector('.monaco-diff-editor')).toBeVisible(), {
      timeout: 10_000,
    });
  },
};
