import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, waitFor } from 'storybook/test';
import { CodeViewer } from '../../../../../packages/client/editor/code-viewer';
import { demoActiveSessionId, LONG_TEXT } from '../../../fixtures/base';
import { editorCode } from '../../../fixtures/editor';
import { ViewerLifecycle } from '../../../fixtures/viewer-lifecycle';

const meta = {
  component: CodeViewer,
  title: 'Components/Editor/CodeViewer',
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div className="termwrap docpanel__body" style={{ height: '100vh' }}>
        <ViewerLifecycle>
          <Story />
        </ViewerLifecycle>
      </div>
    ),
  ],
  args: { doc: editorCode, sessionId: demoActiveSessionId, onReviewCommit: fn() },
} satisfies Meta<typeof CodeViewer>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Editable: Story = {
  play: async ({ canvasElement }) => {
    await waitFor(
      () => expect(canvasElement.querySelector('.view-lines')).toHaveTextContent('recount'),
      { timeout: 10_000 },
    );
  },
};
export const Empty: Story = { args: { doc: { ...editorCode, content: '' } } };
export const LongLine: Story = {
  args: { doc: { ...editorCode, content: `export const releaseDescription = '${LONG_TEXT}';\n` } },
};
export const ReadOnly: Story = { args: { doc: { ...editorCode, readOnlyReason: 'mixed-eol' } } };
export const Binary: Story = {
  args: {
    doc: {
      ...editorCode,
      path: '/demo/compass/cache.bin',
      content: '',
      language: 'plaintext',
      binary: true,
    },
  },
};
export const TailWindow: Story = {
  args: {
    doc: {
      ...editorCode,
      path: '/demo/compass/logs/catalogue.log',
      language: 'plaintext',
      content: '09:00 Harvest tallied\n09:01 Catalogue generated\n',
      truncated: true,
      window: 'tail',
    },
  },
};
export const Focused: Story = {
  play: async (context) => {
    await Editable.play?.(context);
    context.canvasElement.querySelector<HTMLElement>('.monaco-editor textarea')?.focus();
  },
};
