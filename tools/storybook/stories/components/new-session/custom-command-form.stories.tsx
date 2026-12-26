import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ComponentProps } from 'react';
import { expect, fn, userEvent } from 'storybook/test';
import { CustomCommandForm } from '../../../../../packages/client/new-session/new-session-agent';

type Create = NonNullable<ComponentProps<typeof CustomCommandForm>['create']>;
const added: Create = async () => ({ ok: true });
const refused: Create = async () => ({ ok: false, error: 'That command was not found.' });

const meta = {
  title: 'Components/New session/Custom command',
  component: CustomCommandForm,
  parameters: { layout: 'centered' },
  args: { create: added, onDone: fn() },
} satisfies Meta<typeof CustomCommandForm>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = {};
export const Refused: Story = {
  args: { create: refused },
  play: async ({ canvas }) => {
    await userEvent.type(canvas.getByRole('textbox', { name: 'Command' }), 'aider');
    await userEvent.click(canvas.getByRole('button', { name: 'Add' }));
    await expect(await canvas.findByRole('alert')).toBeVisible();
  },
};
