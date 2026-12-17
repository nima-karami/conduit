import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { BreadcrumbBar } from '../../../webview/components/breadcrumb-bar';
import { DocTabs } from '../../../webview/components/doc-tabs';
import { DocView } from '../../../webview/components/doc-view';
import { EditorGroupPane } from '../../../webview/components/editor-group-pane';
import { demoSessions } from '../../fixtures/base';
import { editorDocs } from '../../fixtures/editor';
import { markdownDoc } from '../../fixtures/viewers';

const meta = {
  component: EditorGroupPane,
  title: 'Components/Editor/EditorGroupPane',
  parameters: { layout: 'fullscreen' },
  render: function PaneExample(args) {
    return (
      <div className="editorgroups" style={{ height: '100vh' }}>
        <EditorGroupPane
          {...args}
          tabs={
            <DocTabs
              group={args.group}
              groupActive={args.active}
              docs={editorDocs}
              activeId={editorDocs[1].id}
              previewIds={new Set()}
              showTerminal={args.group === 1}
              split={{ disabledReason: null, onSplit: fn() }}
              terminalIcon={{ type: 'kind', kind: 'terminal' }}
              terminalLabel="Compass workspace"
              onSelect={fn()}
              onClose={fn()}
            />
          }
        />
      </div>
    );
  },
  args: {
    group: 1,
    active: true,
    tabs: null,
    onFocusGroup: fn(),
    top: (
      <BreadcrumbBar
        filePath={markdownDoc.path}
        language={markdownDoc.language}
        activeSession={demoSessions[0]}
        onOpenFile={fn()}
      />
    ),
    children: <DocView doc={editorDocs[1]} file={markdownDoc} onOpenFile={fn()} />,
  },
} satisfies Meta<typeof EditorGroupPane>;
export default meta;
type Story = StoryObj<typeof meta>;

export const ActiveWithBreadcrumb: Story = {};
export const InactiveWithoutBreadcrumb: Story = {
  args: { group: 2, active: false, top: undefined },
};
export const LoadingDocument: Story = { args: { children: <DocView doc={editorDocs[1]} /> } };
