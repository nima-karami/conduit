import type { Meta, StoryObj } from '@storybook/react-vite';
import { useEffect, useRef } from 'react';
import { expect, fn, waitFor } from 'storybook/test';
import { HtmlViewer } from '../../../../../packages/client/html/html-viewer';
import { editorHtml, editorHtmlHost } from '../../../fixtures/editor';
import { ViewerLifecycle } from '../../../fixtures/viewer-lifecycle';
import { observeStoryGuests } from '../../../fixtures/webview-guest';

const meta = {
  component: HtmlViewer,
  title: 'Components/Editor/HtmlViewer',
  parameters: { layout: 'fullscreen', host: editorHtmlHost('ready') },
  render: function HtmlExample(args) {
    const root = useRef<HTMLDivElement>(null);
    useEffect(() => {
      if (!root.current) return;
      return observeStoryGuests(root.current, () => ({
        state: 'loaded',
        html: editorHtml.content,
        title: 'Orchard catalogue',
      }));
    }, []);
    return (
      <div ref={root} className="termwrap docpanel__body" style={{ height: '100vh' }}>
        <ViewerLifecycle>
          <HtmlViewer {...args} />
        </ViewerLifecycle>
      </div>
    );
  },
  args: {
    doc: editorHtml,
    docId: `file:${editorHtml.path}`,
    fallbackView: 'preview',
    dirty: false,
    onOpenExternally: fn(),
    onSave: fn(),
  },
} satisfies Meta<typeof HtmlViewer>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Rendered: Story = {
  play: async ({ canvasElement }) => {
    await waitFor(
      () => {
        const frame = canvasElement.querySelector('webview iframe');
        expect(frame).toBeInstanceOf(HTMLIFrameElement);
        if (frame instanceof HTMLIFrameElement) {
          expect(frame.contentDocument?.querySelector('h1')).toHaveTextContent('Orchard catalogue');
        }
      },
      { timeout: 10_000 },
    );
  },
};
export const Source: Story = { args: { fallbackView: 'source' } };
export const Empty: Story = { args: { doc: { ...editorHtml, content: '' } } };
export const Loading: Story = { parameters: { host: editorHtmlHost('loading') } };
export const Missing: Story = { parameters: { host: editorHtmlHost('missing') } };
export const TooLarge: Story = { parameters: { host: editorHtmlHost('too-large') } };
export const Unreadable: Story = { parameters: { host: editorHtmlHost('unreadable') } };
export const UnsavedSource: Story = { args: { dirty: true, fallbackView: 'source' } };

export const Blocked: Story = { parameters: { host: editorHtmlHost('blocked') } };
export const Unsupported: Story = { parameters: { host: editorHtmlHost('unsupported') } };
export const NetworkBlocked: Story = {
  parameters: { host: editorHtmlHost('network-blocked') },
  play: async (context) => {
    await Rendered.play?.(context);
    await expect(
      await context.canvas.findByText('This page wants to load resources from assets.example.com.'),
    ).toBeVisible();
  },
};
export const GuestCrashed: Story = {
  play: async (context) => {
    await Rendered.play?.(context);
    const guest = context.canvasElement.querySelector('webview');
    if (!guest) throw new Error('HTML preview guest did not mount');
    guest.dispatchEvent(new Event('render-process-gone'));
    await expect(await context.canvas.findByText('The preview stopped responding.')).toBeVisible();
  },
};
