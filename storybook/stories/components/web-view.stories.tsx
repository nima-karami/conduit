import type { Meta, StoryObj } from '@storybook/react-vite';
import { useEffect, useRef } from 'react';
import { expect, fn, userEvent, waitFor } from 'storybook/test';
import { WebView } from '../../../webview/components/web-view';
import { editorHtml, editorWebUrl } from '../../fixtures/editor';
import { ViewerLifecycle } from '../../fixtures/viewer-lifecycle';
import { observeStoryGuests } from '../../fixtures/webview-guest';

const meta = {
  component: WebView,
  title: 'Components/Editor/WebView',
  parameters: { layout: 'fullscreen' },
  render: function WebExample(args, context) {
    const root = useRef<HTMLDivElement>(null);
    const state = context.parameters.guestState;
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
  args: { url: editorWebUrl, onTitle: fn(), onOpenLink: fn(), onGuestFocus: fn() },
} satisfies Meta<typeof WebView>;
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
export const Loading: Story = { parameters: { guestState: 'loading' } };
export const NavigationFailed: Story = { parameters: { guestState: 'failed' } };
export const LongAddressFocused: Story = {
  args: {
    url: `${editorWebUrl}/warehouse/inventory-reconciliation/spring-release/packing-shed-and-storage-overview`,
  },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('textbox'));
  },
};
