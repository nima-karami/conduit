import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn, userEvent } from 'storybook/test';
import { ImageStage } from '../../../webview/components/image-stage';
import { reviewArtwork } from '../../fixtures/review';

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
  play: async ({ canvas }) => {
    const rotate = canvas.getByRole('button', { name: 'Rotate 90 degrees' });
    await userEvent.click(rotate);
  },
};
export const ZoomFocused: Story = {
  play: async ({ canvas }) => {
    const zoom = canvas.getByRole('button', { name: 'Zoom in' });
    await userEvent.click(zoom);
    zoom.focus();
  },
};
