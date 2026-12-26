import type { Meta, StoryObj } from '@storybook/react-vite';
import { useLayoutEffect, useRef, useState } from 'react';
import { fn, userEvent } from 'storybook/test';
import { ContextMenu } from '../../../../packages/client/components/context-menu';
import { LONG_TEXT } from '../../fixtures/base';

const meta = {
  title: 'Primitives/ContextMenu',
  component: ContextMenu,
  parameters: { layout: 'centered' },
  render: function ContextMenuExample(args) {
    const trigger = useRef<HTMLButtonElement>(null);
    const [anchor, setAnchor] = useState<DOMRect | null>(null);
    useLayoutEffect(() => {
      if (trigger.current) setAnchor(trigger.current.getBoundingClientRect());
    }, []);
    return (
      <>
        <button
          type="button"
          className="btn"
          ref={trigger}
          onClick={() => {
            setAnchor(anchor ? null : (trigger.current?.getBoundingClientRect() ?? null));
          }}
          aria-expanded={Boolean(anchor)}
        >
          File actions
        </button>
        {anchor && (
          <ContextMenu
            {...args}
            triggerRef={trigger}
            menu={{ ...args.menu, anchor }}
            onClose={() => {
              setAnchor(null);
              args.onClose();
            }}
          />
        )}
      </>
    );
  },
  args: {
    onClose: fn(),
    menu: {
      x: 0,
      y: 0,
      heading: { title: 'docs/guide.md', description: 'Documentation workspace' },
      items: [
        { label: 'Open preview', onClick: fn() },
        { label: 'Pin tab', checked: true, onClick: fn() },
        { label: 'Reveal in workspace', disabled: true, onClick: fn() },
        { label: 'Remove bookmark', danger: true, separatorBefore: true, onClick: fn() },
      ],
    },
  },
} satisfies Meta<typeof ContextMenu>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Open: Story = {};
export const KeyboardOpen: Story = { args: { menu: { ...meta.args.menu, keyboard: true } } };
export const KeyboardActive: Story = {
  ...KeyboardOpen,
  play: async () => {
    await userEvent.keyboard('{ArrowDown}');
  },
};
export const Submenu: Story = {
  args: {
    menu: {
      ...meta.args.menu,
      keyboard: true,
      items: [
        { label: 'Open with', submenu: () => [{ label: 'Markdown preview', onClick: fn() }] },
        ...meta.args.menu.items,
      ],
    },
  },
  play: async () => {
    await userEvent.keyboard('{ArrowRight}');
  },
};
export const WithDetail: Story = {
  args: {
    menu: {
      ...meta.args.menu,
      items: [{ label: 'Open repository', detail: 'Documentation', onClick: fn() }],
    },
  },
};
export const Empty: Story = { args: { menu: { ...meta.args.menu, items: [] } } };
export const LongLabel: Story = {
  args: {
    menu: { ...meta.args.menu, items: [{ label: LONG_TEXT, onClick: fn() }] },
    maxWidth: 320,
  },
};
export const LongLabelWithDetail: Story = {
  args: {
    menu: {
      ...meta.args.menu,
      items: [{ label: LONG_TEXT, detail: 'Documentation workspace', onClick: fn() }],
    },
    maxWidth: 320,
  },
};
