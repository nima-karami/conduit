import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor } from 'storybook/test';
import { ImageStage } from '../../../../../packages/client/images/image-stage';
import { reviewArtwork } from '../../../fixtures/review';

const meta = {
  component: ImageStage,
  title: 'Components/Review/ImageStage',
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div className="docpanel__body" style={{ height: '100vh' }}>
        <Story />
      </div>
    ),
  ],
  args: {
    src: reviewArtwork('revised').dataUrl,
    label: 'Workspace sign-in branding',
    caption: '400 × 240 px',
    onNatural: fn(),
    onImageMenu: fn(),
  },
} satisfies Meta<typeof ImageStage>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Fit: Story = {};
export const NoControls: Story = { args: { showControls: false } };
export const DecodeError: Story = { args: { src: 'data:image/png;base64,AA==' } };
export const Rotated: Story = {
  play: async ({ canvas, canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelector('.imgstage__img--ready')).toBeVisible());
    canvas.getByRole('img', { name: 'Workspace sign-in branding' }).focus();
    await userEvent.keyboard('r');
  },
};
export const ZoomFocused: Story = {
  play: async ({ canvas, canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelector('.imgstage__img--ready')).toBeVisible());
    canvas.getByRole('button', { name: 'Zoom in' }).focus();
    await userEvent.keyboard('{Enter}');
  },
};
