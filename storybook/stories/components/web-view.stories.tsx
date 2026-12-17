import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ComponentProps } from 'react';
import { useEffect, useRef } from 'react';
import { expect, fn, userEvent, waitFor } from 'storybook/test';
import { WebView } from '../../../webview/components/web-view';
import { editorHtml, editorWebUrl } from '../../fixtures/editor';
import { ViewerLifecycle } from '../../fixtures/viewer-lifecycle';
import { observeStoryGuests } from '../../fixtures/webview-guest';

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
