import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fn, userEvent, waitFor } from 'storybook/test';
import { Divider, type DividerProps } from '../../../../packages/client/components/divider';
import { axisOf } from '../../../../packages/client/components/divider-drag';

const pane = {
  background: 'var(--panel)',
  border: '1px solid var(--border)',
  borderRadius: 'var(--r-panel)',
} as const;

function TwoPanes(args: DividerProps) {
  const [value, setValue] = useState(args.value);
  const across = axisOf(args.grows) === 'x';
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: across ? 'row' : 'column',
        width: 640,
        height: 400,
      }}
    >
      <div style={{ ...pane, flex: `0 0 ${value}px` }} />
      <Divider
        {...args}
        value={value}
        onChange={(next) => {
          setValue(next);
          args.onChange(next);
        }}
      />
      <div style={{ ...pane, flex: 1 }} />
    </div>
  );
}

const meta = {
  title: 'Primitives/Divider',
  component: Divider,
  parameters: { layout: 'centered' },
  render: (args) => <TwoPanes {...args} />,
  args: {
    label: 'Resize the list',
    grows: 'right',
    value: 220,
    standard: 220,
    range: () => ({ least: 120, most: 420 }),
    onChange: fn(),
    onCommit: fn(),
  },
} satisfies Meta<typeof Divider>;
export default meta;

type Story = StoryObj<typeof meta>;

const hold = async (separator: HTMLElement, by: number) => {
  const box = separator.getBoundingClientRect();
  const at = { clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 };
  await userEvent.pointer([
    { keys: '[MouseLeft>]', target: separator, coords: at },
    { target: separator, coords: { ...at, clientX: at.clientX + by } },
  ]);
};

export const AtRest: Story = {};

export const Horizontal: Story = {
  args: { grows: 'down', value: 180, standard: 180 },
};

export const Near: Story = {
  play: async ({ canvas }) => {
    const separator = canvas.getByRole('separator');
    await userEvent.hover(separator);
    await waitFor(() => expect(separator).toHaveAttribute('data-near'));
  },
};

export const Focused: Story = {
  play: async ({ canvas, args }) => {
    const separator = canvas.getByRole('separator');
    await userEvent.tab();
    await expect(separator).toHaveFocus();
    await userEvent.keyboard('{ArrowRight}');
    await expect(args.onCommit).toHaveBeenLastCalledWith(236);
    await userEvent.keyboard('{Shift>}{ArrowLeft}{/Shift}');
    await expect(args.onCommit).toHaveBeenLastCalledWith(172);
  },
};

export const Held: Story = {
  play: async ({ canvas }) => {
    const separator = canvas.getByRole('separator');
    await hold(separator, 60);
    await expect(separator).toHaveAttribute('data-held');
  },
};

export const AtALimit: Story = {
  args: { value: 400 },
  play: async ({ canvas }) => {
    const separator = canvas.getByRole('separator');
    await hold(separator, 200);
    await waitFor(() => expect(separator).toHaveAttribute('aria-valuenow', '420'));
  },
};

export const AboutToClose: Story = {
  args: { value: 140, onClose: fn() },
  play: async ({ canvas }) => {
    const separator = canvas.getByRole('separator');
    await hold(separator, -140);
    await expect(separator).toHaveAttribute('data-closing');
  },
};

export const ReducedMotion: Story = {
  ...Held,
  globals: { reduceMotion: 'on' },
};
