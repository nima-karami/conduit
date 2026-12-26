import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, waitFor } from 'storybook/test';
import { RemoteLocalhostView } from '../../../../../packages/client/web/remote-localhost-view';

const meta = {
  component: RemoteLocalhostView,
  title: 'Components/Editor/RemoteLocalhostView',
  parameters: { layout: 'fullscreen' },
  render: (args) => (
    <div className="webview" style={{ height: '100vh' }}>
      <div className="webview__body">
        <RemoteLocalhostView {...args} />
      </div>
    </div>
  ),
  args: {
    target: {
      kind: 'localhost',
      machine: '00000000-0000-4000-8000-000000000011',
      session: 'deploy',
      url: 'http://localhost:5173/',
    },
  },
} satisfies Meta<typeof RemoteLocalhostView>;
export default meta;

/** No preview worker answers in Storybook. */
export const DidNotLoad: StoryObj<typeof meta> = {
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getByText('This page didn’t load')).toBeVisible());
  },
};
