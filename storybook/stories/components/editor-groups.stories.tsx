import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { useArgs } from 'storybook/preview-api';
import { expect, fn, userEvent, waitFor } from 'storybook/test';
import { DocTabs } from '../../../webview/components/doc-tabs';
import { DocView } from '../../../webview/components/doc-view';
import { EditorGroupPane } from '../../../webview/components/editor-group-pane';
import { EditorGroups } from '../../../webview/components/editor-groups';
import { editorCode, editorGroup, editorSecondGroup } from '../../fixtures/editor';
import { markdownDoc } from '../../fixtures/viewers';

const meta = {
  component: EditorGroups,
  title: 'Components/Editor/EditorGroups',
  parameters: { layout: 'fullscreen' },
  render: function GroupsExample(args) {
    const [, updateArgs] = useArgs<typeof args>();
    const [resize, setResize] = useState<{ base: number; ratio: number } | null>(null);
    const ratio = resize?.base === args.ratio ? resize.ratio : args.ratio;
    const focusGroup: typeof args.onFocusGroup = (group) => {
      if (group !== args.layout.activeGroup)
        updateArgs({ layout: { ...args.layout, activeGroup: group } });
      args.onFocusGroup(group);
    };
    return (
      <main className="centerpane" style={{ height: '100vh' }}>
        <EditorGroups
          {...args}
          ratio={ratio}
          onRatioCommit={(ratio) => {
            setResize({ base: args.ratio, ratio });
            args.onRatioCommit(ratio);
          }}
          onFocusGroup={focusGroup}
          renderGroup={(view) => {
            const [doc] = view.docs;
            const active = view.group === args.layout.activeGroup;
            return (
              <EditorGroupPane
                key={view.group}
                group={view.group}
                active={active}
                onFocusGroup={focusGroup}
                tabs={
                  <DocTabs
                    group={view.group}
                    groupActive={active}
                    docs={view.docs}
                    activeId={view.activeDocId}
                    previewIds={view.previewIds}
                    showTerminal={view.group === 1}
                    split={{
                      disabledReason:
                        args.layout.groups.length > 1 ? 'The editor is already split' : null,
                      onSplit: fn(),
                    }}
                    terminalIcon={{ type: 'kind', kind: 'terminal' }}
                    terminalLabel="Compass workspace"
                    onSelect={fn()}
                    onClose={fn()}
                  />
                }
              >
                <DocView doc={doc} file={view.group === 1 ? editorCode : markdownDoc} />
              </EditorGroupPane>
            );
          }}
        />
      </main>
    );
  },
  args: {
    layout: { activeGroup: 1, groups: [editorGroup], webDocs: [] },
    ratio: 0.5,
    onRatioCommit: fn(),
    renderGroup: fn(),
    webDocs: [],
    webPlacement: fn(() => null),
    renderWeb: fn(),
    onFocusGroup: fn(),
    onMoveTab: fn(),
    terminalGroup: 1,
  },
} satisfies Meta<typeof EditorGroups>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Single: Story = {
  play: async ({ canvasElement }) => {
    await waitFor(() =>
      expect(canvasElement.querySelector('.view-lines')).toHaveTextContent('recount'),
    );
  },
};
export const Split: Story = {
  args: { layout: { activeGroup: 2, groups: [editorGroup, editorSecondGroup], webDocs: [] } },
};
export const ResizeFocused: Story = {
  ...Split,
  play: async ({ canvas }) => {
    const divider = canvas.getByRole('separator');
    divider.focus();
    await userEvent.keyboard('{ArrowLeft}{ArrowLeft}');
    await waitFor(() => expect(Number(divider.getAttribute('aria-valuenow'))).toBeLessThan(50));
  },
};
