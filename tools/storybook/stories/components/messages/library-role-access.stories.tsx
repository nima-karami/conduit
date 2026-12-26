import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn } from 'storybook/test';
import { LibraryRoleAccess } from '../../../../../packages/client/library/library-role-access';
import { libraryHost } from '../../../fixtures/messages';

const meta = {
  title: 'Components/Messages/LibraryRoleAccess',
  component: LibraryRoleAccess,
  parameters: { layout: 'centered' },

  args: { role: { id: 'worker', name: 'Worker' }, onOpenLibrary: fn() },
} satisfies Meta<typeof LibraryRoleAccess>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Populated: Story = {
  parameters: { host: libraryHost() },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('checkbox', { name: 'Orchard handbook' })).toBeChecked();
  },
};
export const Empty: Story = { parameters: { host: libraryHost('empty') } };
export const Loading: Story = { parameters: { host: libraryHost('loading') } };
export const Disabled: Story = { ...Populated, args: { disabled: true } };
