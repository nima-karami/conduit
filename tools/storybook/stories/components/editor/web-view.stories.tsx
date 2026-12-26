import { qualify } from '@conduit/workspace/contracts/machine-id';
import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ComponentProps } from 'react';
import { useEffect, useRef } from 'react';
import { expect, fn, userEvent, waitFor } from 'storybook/test';
import {
  createFakeNetwork,
  demoDirectory,
  MACHINES,
  withOffline,
} from '../../../../../packages/client/dashboard/network.fake';
import { NetworkStoreContext } from '../../../../../packages/client/shell/seams';
import { WebView } from '../../../../../packages/client/web/web-view';
import { editorHtml, editorWebUrl } from '../../../fixtures/editor';
import { ViewerLifecycle } from '../../../fixtures/viewer-lifecycle';
import { observeStoryGuests } from '../../../fixtures/webview-guest';

type WebStoryArgs = ComponentProps<typeof WebView> & {
  guestState: 'loaded' | 'loading' | 'failed';
};

const meta = {
  component: WebView,
  title: 'Components/Editor/WebView',
  parameters: { layout: 'fullscreen' },
  render: function WebExample({ guestState: state, ...args }) {
    const root = useRef<HTMLDivElement>(null);
    useEffect(() => {
      if (!root.current) return;
      return observeStoryGuests(root.current, () => {
        if (state === 'loading') return { state };
        if (state === 'failed')
          return { state, errorCode: -105, errorDescription: 'Name not resolved' };
        return { state: 'loaded', html: editorHtml.content, title: 'Orchard catalogue' };
      });
    }, [state]);
    return (
      <div ref={root} className="docpanel__body" style={{ height: '100vh' }}>
        <ViewerLifecycle>
          <WebView {...args} />
        </ViewerLifecycle>
      </div>
    );
  },
  args: {
    guestState: 'loaded',
    url: editorWebUrl,
    onTitle: fn(),
    onOpenLink: fn(),
    onGuestFocus: fn(),
  },
} satisfies Meta<WebStoryArgs>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Loaded: Story = {
  play: async ({ canvasElement }) => {
    await waitFor(
      () => expect(canvasElement.querySelector('button[title="Reload"]')).toBeVisible(),
      { timeout: 10_000 },
    );
  },
};
export const Loading: Story = { args: { guestState: 'loading' } };
export const NavigationFailed: Story = { args: { guestState: 'failed' } };
export const LongAddressFocused: Story = {
  args: {
    url: `${editorWebUrl}/warehouse/inventory-reconciliation/spring-release/packing-shed-and-storage-overview`,
  },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('textbox'));
  },
};

const agentPage = 'http://localhost:5173/';
const sams = createFakeNetwork().store;
const offline = createFakeNetwork({
  directory: withOffline(demoDirectory, MACHINES.workstation),
}).store;

function refused(store: typeof sams, sessionId: string, url: string, words: RegExp): Story {
  return {
    render: () => (
      <NetworkStoreContext value={store}>
        <div className="docpanel__body" style={{ height: '100vh' }}>
          <WebView url={url} sessionId={sessionId} />
        </div>
      </NetworkStoreContext>
    ),
    play: async ({ canvas }) => {
      await expect(canvas.getByText(words)).toBeVisible();
    },
  };
}

export const AgentPageNeedsControl = refused(
  sams,
  qualify(MACHINES.sams, 'search'),
  agentPage,
  /You need Control/,
);
export const AgentPageOffline = refused(
  offline,
  qualify(MACHINES.workstation, 'deploy'),
  agentPage,
  /is offline/,
);
export const AgentPageOverHttps = refused(
  sams,
  qualify(MACHINES.workstation, 'deploy'),
  'https://localhost:5173/',
  /open over http/,
);

export const AgentPagePrivateAddress: Story = {
  render: () => (
    <NetworkStoreContext value={sams}>
      <div className="docpanel__body" style={{ height: '100vh' }}>
        <WebView url="http://192.168.1.1/" sessionId={qualify(MACHINES.workstation, 'deploy')} />
      </div>
    </NetworkStoreContext>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('link', { name: 'http://192.168.1.1/' })).toBeVisible();
  },
};
