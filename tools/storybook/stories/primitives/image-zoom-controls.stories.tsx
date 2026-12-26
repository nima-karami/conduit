import type { Meta, StoryObj } from '@storybook/react-vite';
import { useArgs } from 'storybook/preview-api';
import { fn } from 'storybook/test';
import { ImageZoomControls } from '../../../../packages/client/images/image-stage';
import { LONG_TEXT } from '../../fixtures/base';

const meta = {
  title: 'Primitives/ImageZoomControls',
  component: ImageZoomControls,
  parameters: { layout: 'centered' },
  render: function ZoomExample(args) {
    const [, updateArgs] = useArgs<typeof args>();
    return (
      <ImageZoomControls
        {...args}
        zoomIn={() => {
          updateArgs({ zoom: args.zoom * 1.2 });
          args.zoomIn();
        }}
        zoomOut={() => {
          updateArgs({ zoom: args.zoom / 1.2 });
          args.zoomOut();
        }}
        resetView={() => {
          updateArgs({ zoom: 1 });
          args.resetView();
        }}
      />
    );
  },
  args: {
    className: 'imgdiff__zoom-controls',
    label: 'navigation-overview.png',
    zoom: 1,
    zoomIn: fn(),
    zoomOut: fn(),
    resetView: fn(),
    rotate: fn(),
  },
} satisfies Meta<typeof ImageZoomControls>;

export default meta;

type Story = StoryObj<typeof meta>;

export const ActualSize: Story = {};
export const Zoomed: Story = { args: { zoom: 1.5 } };
export const Disabled: Story = { args: { disabled: true } };
export const LongName: Story = { args: { label: LONG_TEXT } };
export const Focused: Story = {
  play: async ({ canvas }) => {
    canvas.getByRole('button', { name: 'Zoom in' }).focus();
  },
};
