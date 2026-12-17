import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { DocView } from '../../../webview/components/doc-view';
import { demoSessions, LONG_TEXT } from '../../fixtures/base';
import { editorCode, editorDocs } from '../../fixtures/editor';
import { longMarkdownDoc, markdownDoc } from '../../fixtures/viewers';

const meta = {
  component: DocView,
  title: 'Components/Editor/DocView',
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div className="docpanel__body" style={{ height: '100vh' }}>
        <Story />
      </div>
    ),
  ],
  args: {
    doc: editorDocs[1],
    file: markdownDoc,
    activeSession: demoSessions[0],
    onOpenFile: fn(),
    onCloseDoc: fn(),
    onReviewCommit: fn(),
  },
} satisfies Meta<typeof DocView>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Markdown: Story = {};
export const SourceFile: Story = { args: { doc: editorDocs[0], file: editorCode } };
export const Loading: Story = { args: { file: undefined } };
export const Missing: Story = {
  args: { file: { ...markdownDoc, content: '', error: 'This file could not be found.' } },
};
export const LongMarkdown: Story = { args: { file: longMarkdownDoc } };
export const DiffLoading: Story = {
  args: {
    doc: { ...editorDocs[0], id: `diff:${editorDocs[0].path}`, kind: 'diff' },
    file: undefined,
  },
};
export const LongReadError: Story = {
  args: { file: { ...markdownDoc, content: '', error: LONG_TEXT } },
};
