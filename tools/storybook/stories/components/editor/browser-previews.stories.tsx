import { qualify } from '@conduit/workspace/contracts/machine-id';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, waitFor } from 'storybook/test';
import { installBrowserShell, isBrowserShell } from '../../../../../packages/client/bridge';
import { createFakeNetwork, MACHINES } from '../../../../../packages/client/dashboard/network.fake';
import { HtmlViewer } from '../../../../../packages/client/html/html-viewer';
import { NetworkStoreContext } from '../../../../../packages/client/shell/seams';
import { WebView } from '../../../../../packages/client/web/web-view';

const page = '<!doctype html><title>Orchard</title><h1>Orchard catalogue</h1>';
const network = createFakeNetwork();

/** What a browser shows where Desktop has a `<webview>`: pages of another machine in frames. The
 *  story's id leaves it without the Desktop bridge (fixtures/shells.ts). */
const meta = {
  title: 'Components/Editor/Browser previews',
  parameters: { layout: 'fullscreen' },
  beforeEach() {
    if (isBrowserShell()) return;
    installBrowserShell('0.0.0', {
      preview: async (frame) => {
        frame.srcdoc = page;
        return () => {};
      },
    });
  },
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const AgentPage: Story = {
  render: () => (
    <NetworkStoreContext value={network.store}>
      <div className="docpanel__body" style={{ height: '100vh' }}>
        <WebView url="http://localhost:5173/" sessionId={qualify(MACHINES.workstation, 'deploy')} />
      </div>
    </NetworkStoreContext>
  ),
  play: async ({ canvas, canvasElement }) => {
    await waitFor(
      () => {
        const shown = canvasElement.querySelector('iframe')?.contentDocument?.querySelector('h1');
        expect(shown).toHaveTextContent('Orchard catalogue');
      },
      { timeout: 10_000 },
    );
    await expect(canvas.getByRole('textbox', { name: 'Address' })).toHaveValue('localhost:5173/');
    await expect(canvas.getByRole('button', { name: 'Reload' })).toBeVisible();
  },
};

export const HtmlFileOfAnotherMachine: Story = {
  render: () => {
    const path = qualify(MACHINES.workstation, '/w/catalogue.html');
    return (
      <div className="docpanel__body" style={{ height: '100vh' }}>
        <HtmlViewer
          doc={{ path, content: page, language: 'html', binary: false, truncated: false }}
          docId={`file:${path}`}
          fallbackView="preview"
          dirty={false}
          onOpenExternally={() => {}}
          onSave={() => undefined}
        />
      </div>
    );
  },
  // Its page arrives over the machine's connection, which no story has, so this is the failure.
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('This page didn’t load.')).toBeVisible();
  },
};
