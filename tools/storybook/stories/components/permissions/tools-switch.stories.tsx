import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent } from 'storybook/test';
import { ToolsSwitch } from '../../../../../packages/client/settings/sections/permissions';
import { onThisComputer } from '../settings/target-decorator';

const meta = {
  component: ToolsSwitch,
  title: 'Components/Permissions/Tools switch',
  args: { serverConnected: true },
  decorators: [onThisComputer],
} satisfies Meta<typeof ToolsSwitch>;
export default meta;

export const On: StoryObj<typeof meta> = {};
export const SecondPress: StoryObj<typeof meta> = {
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('switch', { name: 'Conduit tools for agents' }));
    await expect(await canvas.findByRole('button', { name: 'Turn off?' })).toBeVisible();
    const toggle = canvas.getByRole('switch', { name: 'Turn off Conduit tools for agents?' });
    await expect(toggle).toBeChecked();
  },
};
