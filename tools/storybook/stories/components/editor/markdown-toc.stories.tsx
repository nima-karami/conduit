import type { Meta, StoryObj } from '@storybook/react-vite';
import { useArgs } from 'storybook/preview-api';
import { fn } from 'storybook/test';
import { MarkdownToc } from '../../../../../packages/client/markdown/markdown-toc';

const meta = {
  component: MarkdownToc,
  title: 'Components/Editor/MarkdownToc',
  parameters: { layout: 'centered' },
  render: function OutlineExample(args) {
    const [, updateArgs] = useArgs<typeof args>();
    return (
      <MarkdownToc
        {...args}
        onJump={(activeId) => {
          updateArgs({ activeId });
          args.onJump(activeId);
        }}
        onToggleCollapse={(id) => {
          const collapsed = new Set(args.collapsed);
          if (collapsed.has(id)) collapsed.delete(id);
          else collapsed.add(id);
          updateArgs({ collapsed });
          args.onToggleCollapse(id);
        }}
      />
    );
  },
  args: {
    entries: [
      { id: 'before-release', text: 'Before release', level: 2, depth: 0 },
      {
        id: 'packing',
        text: 'Check packing shed inventory against the latest harvest report',
        level: 3,
        depth: 1,
      },
      { id: 'after-release', text: 'After release', level: 2, depth: 0 },
    ],
    activeId: 'packing',
    open: true,
    collapsed: new Set<string>(),
    onJump: fn(),
    onToggleCollapse: fn(),
  },
} satisfies Meta<typeof MarkdownToc>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Expanded: Story = {};
export const SectionCollapsed: Story = {
  args: { collapsed: new Set(['before-release']), activeId: 'before-release' },
};
export const Closed: Story = { args: { open: false } };
export const Empty: Story = { args: { entries: [], activeId: null } };
