import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, waitFor } from 'storybook/test';
import { RemoteDocView } from '../../../webview/components/remote-doc-view';
import { editorCode } from '../../fixtures/editor';
import { remoteFileDoc, remoteFileHost, remoteReadError } from '../../fixtures/links';
import { workshop } from '../../fixtures/settings-machines';
import { markdownDoc, pdfDoc } from '../../fixtures/viewers';

const meta = {
  component: RemoteDocView,
  title: 'Components/Links/Remote document',
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div className="docpanel" style={{ height: 650, display: 'flex', flexDirection: 'column' }}>
        <Story />
      </div>
    ),
  ],
  args: { doc: remoteFileDoc(editorCode), machineName: workshop.name },
} satisfies Meta<typeof RemoteDocView>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Source: Story = {
  parameters: { host: remoteFileHost({ ok: true, file: editorCode }) },
  play: async ({ canvasElement }) =>
    waitFor(() => expect(canvasElement.querySelector('.monaco-editor')).toBeVisible(), {
      timeout: 10_000,
    }),
};
export const MarkdownSource: Story = {
  args: { doc: remoteFileDoc(markdownDoc) },
  parameters: { host: remoteFileHost({ ok: true, file: markdownDoc }) },
  play: Source.play,
};
export const Pdf: Story = {
  args: { doc: remoteFileDoc(pdfDoc) },
  parameters: { host: remoteFileHost({ ok: true, file: pdfDoc }) },
};
export const Loading: Story = {
  parameters: { host: remoteFileHost() },
  play: async ({ canvas }) => expect(await canvas.findByText('Loading…')).toBeVisible(),
};
export const Refused: Story = { parameters: { host: remoteFileHost(remoteReadError) } };
export const Truncated: Story = {
  parameters: { host: remoteFileHost({ ok: true, file: { ...editorCode, truncated: true } }) },
  play: async ({ canvas }) =>
    expect(await canvas.findByText(/showing the first 2 MB/)).toBeVisible(),
};
