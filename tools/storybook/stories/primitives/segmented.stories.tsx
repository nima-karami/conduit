import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor } from 'storybook/test';
import { Segmented } from '../../../../packages/client/components/segmented';
import { IconBranch, IconDoc, IconTerminal } from '../../../../packages/client/icons';
import { LONG_TEXT } from '../../fixtures/base';
import { controlled } from '../../lib/controlled';

const DENSITY = [
  { id: 'comfortable', label: 'Comfortable' },
  { id: 'compact', label: 'Compact' },
];

const meta = {
  title: 'Primitives/Segmented',
  component: Segmented,
  parameters: { layout: 'centered' },
  render: controlled(Segmented<string>, { value: 'value', onChange: 'onChange' }),
  args: { label: 'Panel density', value: 'comfortable', options: DENSITY, onChange: fn() },
} satisfies Meta<typeof Segmented<string>>;
export default meta;

type Story = StoryObj<typeof meta>;

/** The story's args, and so the choice, change a render after the input. */
const chosen = (radio: HTMLElement) => waitFor(() => expect(radio).toBeChecked());
const shown = (tab: HTMLElement) =>
  waitFor(() => expect(tab).toHaveAttribute('aria-selected', 'true'));

export const Labels: Story = {
  play: async ({ canvas }) => {
    const first = canvas.getByRole('radio', { name: 'Comfortable' });
    const second = canvas.getByRole('radio', { name: 'Compact' });
    await userEvent.click(second);
    await chosen(second);
    await userEvent.keyboard('{ArrowRight}');
    await chosen(first);
    await expect(first).toHaveFocus();
    await userEvent.keyboard('{End}');
    await chosen(second);
    await userEvent.keyboard('{Home}');
    await chosen(first);
    await expect(second).toHaveAttribute('tabindex', '-1');
  },
};

const VIEWS = [
  { id: 'terminal', label: 'Terminal', icon: <IconTerminal size={14} /> },
  { id: 'files', label: 'Files', icon: <IconDoc size={14} /> },
  { id: 'changes', label: 'Changes', icon: <IconBranch size={14} /> },
];

export const IconsOnly: Story = {
  args: { value: 'terminal', options: VIEWS.map((o) => ({ ...o, iconOnly: true })) },
};
export const IconWithLabel: Story = { args: { value: 'files', options: VIEWS } };
export const Counts: Story = {
  args: {
    value: 'open',
    options: [
      { id: 'open', label: 'Open', count: 2 },
      { id: 'history', label: 'History', count: 14 },
    ],
  },
};
export const Swatches: Story = {
  args: {
    value: 'magenta',
    options: [
      { id: 'magenta', label: 'Magenta', swatch: '#ff4d8d' },
      { id: 'violet', label: 'Violet', swatch: '#8b7cff' },
      { id: 'lagoon', label: 'Lagoon', swatch: '#3fd9c4' },
    ],
  },
};
export const Small: Story = { args: { size: 'small' } };
export const FullWidth: Story = {
  args: { fullWidth: true },
  parameters: { layout: 'padded' },
};
export const DisabledOption: Story = {
  args: {
    options: [...DENSITY, { id: 'cosy', label: 'Cosy', disabled: true, tooltip: 'Not available' }],
  },
  play: async ({ canvas }) => {
    canvas.getByRole('radio', { name: 'Compact' }).focus();
    await userEvent.keyboard('{ArrowRight}');
    await expect(canvas.getByRole('radio', { name: 'Comfortable' })).toBeChecked();
  },
};
export const Disabled: Story = { args: { disabled: true } };
export const Tabs: Story = {
  args: {
    variant: 'tabs',
    label: 'Library',
    value: 'files',
    options: [
      { id: 'files', label: 'Files' },
      { id: 'changes', label: 'Changes', count: 3 },
      { id: 'history', label: 'History' },
    ],
  },
  play: async ({ canvas }) => {
    canvas.getByRole('tab', { name: 'Files' }).focus();
    await userEvent.keyboard('{ArrowRight}');
    await shown(canvas.getByRole('tab', { name: 'Changes (3)' }));
    await userEvent.click(canvas.getByRole('tab', { name: 'History' }));
    await shown(canvas.getByRole('tab', { name: 'History' }));
  },
};
export const LongLabel: Story = {
  args: { options: [{ id: 'comfortable', label: LONG_TEXT }, DENSITY[1]] },
};
export const Empty: Story = { args: { options: [], value: null } };
