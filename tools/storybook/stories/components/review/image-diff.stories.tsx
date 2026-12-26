import type { Meta, StoryObj } from '@storybook/react-vite';
import { userEvent } from 'storybook/test';
import { ImageDiff } from '../../../../../packages/client/images/image-diff';
import { reviewArtwork, reviewImageDiff } from '../../../fixtures/review';
import { ViewerLifecycle } from '../../../fixtures/viewer-lifecycle';

const meta = {
  component: ImageDiff,
  title: 'Components/Review/ImageDiff',
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div className="docpanel__body" style={{ height: '100vh' }}>
        <ViewerLifecycle>
          <Story />
        </ViewerLifecycle>
      </div>
    ),
  ],
  args: { doc: reviewImageDiff },
} satisfies Meta<typeof ImageDiff>;
export default meta;
type Story = StoryObj<typeof meta>;

export const SideBySide: Story = {};
export const Swipe: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Swipe' }));
  },
};
export const Onion: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Onion' }));
  },
};
export const Flip: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'A/B' }));
  },
};
export const Added: Story = {
  args: { doc: { ...reviewImageDiff, image: { status: 'added', work: reviewArtwork('revised') } } },
};
export const Deleted: Story = {
  args: {
    doc: { ...reviewImageDiff, image: { status: 'deleted', head: reviewArtwork('original') } },
  },
};
export const Unreadable: Story = {
  args: { doc: { ...reviewImageDiff, image: { status: 'modified' } } },
};
export const TooLarge: Story = {
  args: { doc: { ...reviewImageDiff, image: { status: 'modified', overCap: true } } },
};
