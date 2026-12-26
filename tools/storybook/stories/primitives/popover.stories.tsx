import type { Meta, StoryObj } from '@storybook/react-vite';
import { useLayoutEffect, useRef, useState } from 'react';
import { fn } from 'storybook/test';
import { EmptyState } from '../../../../packages/client/components/empty-state';
import { Popover } from '../../../../packages/client/components/popover';
import { LONG_TEXT } from '../../fixtures/base';

const meta = {
  title: 'Primitives/Popover',
  component: Popover,
  parameters: { layout: 'centered' },
  render: function PopoverExample(args) {
    const trigger = useRef<HTMLButtonElement>(null);
    const [anchor, setAnchor] = useState<DOMRect | null>(null);
    useLayoutEffect(() => {
      if (trigger.current) setAnchor(trigger.current.getBoundingClientRect());
    }, []);
    function toggle() {
      setAnchor(anchor ? null : (trigger.current?.getBoundingClientRect() ?? null));
    }
    return (
      <>
        <button
          type="button"
          className="btn"
          ref={trigger}
          onClick={toggle}
          aria-expanded={Boolean(anchor)}
        >
          Review details
        </button>
        {anchor && (
          <Popover
            {...args}
            anchor={anchor}
            triggerRef={trigger}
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
    children: (
      <EmptyState title="Review in progress" hint="Alex is reviewing the navigation changes." />
    ),
  },
} satisfies Meta<typeof Popover>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Anchored: Story = {};
export const LongContent: Story = {
  args: { children: <EmptyState title="Review in progress" hint={LONG_TEXT} /> },
};
export const Above: Story = { args: { side: 'above' } };
