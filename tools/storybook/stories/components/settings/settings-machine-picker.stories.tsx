import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, within } from 'storybook/test';
import { SettingsMachinePicker } from '../../../../../packages/client/settings/settings-machine-picker';
import { LONG_TEXT } from '../../../fixtures/base';
import { linkedMachines, workshop } from '../../../fixtures/settings-machines';
import { controlled } from '../../../lib/controlled';

const meta = {
  title: 'Components/Settings/Machine picker',
  component: SettingsMachinePicker,
  render: controlled(SettingsMachinePicker, { value: 'value', onChange: 'onChange' }),
  args: { machines: linkedMachines, value: null, onChange: fn() },
} satisfies Meta<typeof SettingsMachinePicker>;
export default meta;

type Story = StoryObj<typeof meta>;
export const ThisComputer: Story = {};
export const LocalOnly: Story = {
  args: { machines: [] },
  play: async ({ canvas }) =>
    expect(canvas.queryByRole('combobox', { name: 'Settings machine' })).not.toBeInTheDocument(),
};
export const RemoteSelected: Story = { args: { value: workshop.machineId } };
export const LongMachineName: Story = {
  args: { machines: [{ ...workshop, name: LONG_TEXT }], value: workshop.machineId },
};
export const OpenFromKeyboard: Story = {
  play: async ({ canvas, canvasElement }) => {
    const picker = await canvas.findByRole('combobox', { name: 'Settings machine' });
    await userEvent.tab();
    await expect(picker).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}');
    const list = await within(canvasElement.ownerDocument.body).findByRole('listbox');
    await expect(within(list).getAllByRole('option')).toHaveLength(4);
    await expect(picker).toHaveAttribute('aria-expanded', 'true');
  },
};
