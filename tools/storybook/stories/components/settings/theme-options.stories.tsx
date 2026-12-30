import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ComponentProps, CSSProperties } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { ThemeOptionPicker } from '../../../../../packages/client/settings/theme-options';
import { THEMES, themePicks } from '../../../../../packages/workspace/themes/registry';
import { controlled } from '../../../lib/controlled';

type Props = Omit<ComponentProps<typeof ThemeOptionPicker>, 'pick'>;

/** Every pick on offer, as Appearance lists them. */
function Pickers({ theme, stored, onChange }: Props) {
  return (
    <div style={{ display: 'grid', gap: 12, justifyItems: 'end', maxWidth: 760 }}>
      {themePicks(theme, stored).map((pick) => (
        <ThemeOptionPicker
          key={pick.option.id}
          theme={theme}
          stored={stored}
          pick={pick}
          onChange={onChange}
        />
      ))}
    </div>
  );
}

const meta = {
  title: 'Components/Settings/ThemeOptions',
  component: ThemeOptionPicker,
  parameters: { layout: 'centered' },
  render: controlled(Pickers, { value: 'stored', onChange: 'onChange' }),
  args: { theme: THEMES[0], stored: {}, pick: themePicks(THEMES[0], {})[0], onChange: fn() },
} satisfies Meta<typeof ThemeOptionPicker>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Picked: Story = { args: { stored: { liquid: { colour: 'lagoon' } } } };
export const Background: Story = {
  args: {
    stored: { liquid: { background: 'paper', 'colour-paper': 'moss', 'colour-mist': 'pine' } },
  },
};
export const Narrow: Story = {
  decorators: [(Shown) => <div style={{ width: 320 }}>{<Shown />}</div>],
};

export const NarrowLargeText: Story = {
  decorators: [
    (Shown) => (
      <div style={{ width: 320, '--font-scale': 2 } as CSSProperties}>
        <Shown />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    for (const tile of page.getAllByRole('radio')) {
      const label = tile.querySelector('.segmented__label');
      if (!label) throw new Error('Missing background name');
      await expect(label).toBeVisible();
      const text = document.createRange();
      text.selectNodeContents(label);
      const bounds = tile.getBoundingClientRect();
      for (const line of text.getClientRects()) {
        expect(line.left).toBeGreaterThanOrEqual(bounds.left);
        expect(line.right).toBeLessThanOrEqual(bounds.right);
        expect(line.top).toBeGreaterThanOrEqual(bounds.top);
        expect(line.bottom).toBeLessThanOrEqual(bounds.bottom);
      }
    }
  },
};

export const WithTheKeyboard: Story = {
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    const background = page.getByRole('radiogroup', { name: 'Background' });
    within(background).getByRole('radio', { name: 'Liquid Night' }).focus();
    await userEvent.keyboard('{ArrowRight}');
    const mist = await within(background).findByRole('radio', { name: 'Mist on the ridges' });
    await waitFor(() => expect(mist).toBeChecked());
    await expect(mist).toHaveFocus();
    await userEvent.tab();
    await expect(page.getByRole('radio', { name: 'Dusk' })).toHaveFocus();
    await userEvent.keyboard('{End}');
    await waitFor(() => expect(page.getByRole('radio', { name: 'Pine' })).toBeChecked());
    await userEvent.click(page.getByRole('radio', { name: 'Star trails' }));
    await waitFor(() => expect(page.getByRole('radio', { name: 'Indigo' })).toBeChecked());
    await expect(mist.querySelector('.themepic')).toHaveAttribute('data-still', 'mist-pine');
    await userEvent.click(page.getByRole('radio', { name: 'Mist on the ridges' }));
    await waitFor(() => expect(page.getByRole('radio', { name: 'Pine' })).toBeChecked());
  },
};
