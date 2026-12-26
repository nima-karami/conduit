import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { DocView } from '../../../../../packages/client/editor/doc-view';
import type { OpenDoc } from '../../../../../packages/client/editor/docs';
import type { FileDiffDTO } from '../../../../../packages/workspace/protocol';
import { demoSessions, LONG_TEXT } from '../../../fixtures/base';
import { editorCode, editorDocs } from '../../../fixtures/editor';
import { longMarkdownDoc, markdownDoc } from '../../../fixtures/viewers';

const meta = {
  component: DocView,
  title: 'Components/Editor/DocView',
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div className="termwrap docpanel__body" style={{ height: '100vh' }}>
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
  args: {
    file: {
      ...markdownDoc,
      content: '',
      error: 'This file no longer exists. It was moved or deleted.',
    },
  },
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

const diffTab: OpenDoc = { ...editorDocs[0], id: `diff:${editorDocs[0].path}`, kind: 'diff' };
const blankDiff: FileDiffDTO = { path: diffTab.path, binary: false, head: '', work: '' };

export const DiffLoaded: Story = {
  args: {
    doc: diffTab,
    file: undefined,
    diff: {
      ...blankDiff,
      head: editorCode.content,
      work: editorCode.content.replace('crates: 24', 'crates: 26'),
    },
  },
};
export const DiffReadError: Story = {
  args: {
    doc: diffTab,
    file: undefined,
    diff: { ...blankDiff, error: 'Could not read the working tree.' },
    onRetryDiff: fn(),
  },
};
export const DiffConflicted: Story = {
  args: {
    doc: { ...diffTab, diffScope: 'staged' },
    file: undefined,
    diff: { ...blankDiff, unmerged: true },
    onOpenFullDiff: fn(),
  },
};
export const DiffEmptySide: Story = {
  args: { doc: { ...diffTab, diffScope: 'unstaged' }, file: undefined, diff: blankDiff },
};
