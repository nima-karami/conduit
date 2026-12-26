import type { Meta, StoryObj } from '@storybook/react-vite';
import { useArgs } from 'storybook/preview-api';
import { fn } from 'storybook/test';
import { updateDirty } from '../../../../../packages/client/editor/dirty-store';
import { DocTabs } from '../../../../../packages/client/editor/doc-tabs';
import { editorDocs } from '../../../fixtures/editor';

const meta = {
  component: DocTabs,
  title: 'Components/Editor/DocTabs',
  parameters: { layout: 'fullscreen' },
  render: function TabsExample(args) {
    const [, updateArgs] = useArgs<typeof args>();
    return (
      <DocTabs
        {...args}
        onSelect={(activeId) => {
          updateArgs({ activeId });
          args.onSelect(activeId);
        }}
        onClose={(id) => {
          const docs = args.docs.filter((doc) => doc.id !== id);
          updateArgs({
            docs,
            activeId: args.activeId === id ? (docs[0]?.id ?? null) : args.activeId,
          });
          args.onClose(id);
        }}
      />
    );
  },
  args: {
    group: 1,
    groupActive: true,
    showTerminal: true,
    split: { disabledReason: null, onSplit: fn() },
    docs: editorDocs,
    activeId: editorDocs[0].id,
    previewIds: new Set([editorDocs[0].id]),
    terminalLabel: 'Compass workspace',
    terminalIcon: { type: 'kind', kind: 'terminal' },
    onSelect: fn(),
    onClose: fn(),
    onPinDoc: fn(),
    onTabContextMenu: fn(),
    onTerminalTabContextMenu: fn(),
    onReorder: fn(),
    onMoveTab: fn(),
  },
} satisfies Meta<typeof DocTabs>;
export default meta;
type Story = StoryObj<typeof meta>;

export const PreviewTab: Story = {};
export const TerminalOnly: Story = {
  args: {
    docs: [],
    activeId: null,
    previewIds: new Set(),
    split: { disabledReason: 'Open a document to split the editor', onSplit: fn() },
  },
};
export const InactiveSecondGroup: Story = {
  args: {
    group: 2,
    groupActive: false,
    showTerminal: false,
    docs: [editorDocs[1]],
    activeId: editorDocs[1].id,
    previewIds: new Set(),
  },
};
export const Overflow: Story = {
  args: {
    docs: Array.from({ length: 14 }, (_, index) => {
      const title = `orchard-catalogue-release-candidate-${index + 1}.md`;
      const path = `/demo/compass/releases/${title}`;
      return { ...editorDocs[1], id: `file:${path}`, path, title };
    }),
    activeId: null,
    previewIds: new Set(),
  },
};

export const Unsaved: Story = {
  args: { previewIds: new Set() },
  play: async () => {
    updateDirty(editorDocs[0].path, 'export const crates = 24;', 'export const crates = 26;');
  },
};
export const SaveConflict: Story = {
  args: {
    previewIds: new Set(),
    saveStatuses: new Map([
      [editorDocs[0].path, { phase: 'conflict', edited: true, conflict: 'changed', error: null }],
    ]),
  },
};
