import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import type { FileContentDTO } from '../../../src/protocol';
import { ImageViewer } from '../../../webview/components/image-viewer';
import { reviewArtwork, reviewImagePath } from '../../fixtures/review';
import { ViewerLifecycle } from '../../fixtures/viewer-lifecycle';

const doc: FileContentDTO = {
  path: reviewImagePath,
  content: '',
  language: 'svg',
  truncated: false,
  binary: true,
  image: reviewArtwork('revised'),
};
const meta = {
  component: ImageViewer,
  title: 'Components/Review/ImageViewer',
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
  args: { doc },
} satisfies Meta<typeof ImageViewer>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Loaded: Story = {};
export const Missing: Story = { args: { doc: { ...doc, image: undefined } } };
export const TooLarge: Story = {
  args: { doc: { ...doc, image: undefined, error: 'Image too large to preview (32 MB)' } },
};
export const LocalActions: Story = {
  play: async ({ canvas, canvasElement }) => {
    const stage = canvas.getByRole('img', { name: 'workspace-sign-in-branding.svg' });
    await waitFor(() => expect(stage).toHaveAttribute('aria-keyshortcuts'));
    stage.focus();
    await userEvent.keyboard('{Shift>}{F10}{/Shift}');
    await within(canvasElement.ownerDocument.body).findByRole('menu');
  },
};
export const RemoteActions: Story = { ...LocalActions, args: { remote: true } };
