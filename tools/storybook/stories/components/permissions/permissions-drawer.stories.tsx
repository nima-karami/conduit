import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn } from 'storybook/test';
import { PermissionsDrawer } from '../../../../../packages/client/permissions/permissions-drawer';
import { LONG_TEXT } from '../../../fixtures/base';
import { catalogueProfile } from '../../../fixtures/permissions';

const meta = {
  component: PermissionsDrawer,
  title: 'Components/Permissions/Drawer',
  decorators: [
    (Story) => (
      <div className="permissions-roles__side" style={{ maxWidth: 420, height: 560 }}>
        <Story />
      </div>
    ),
  ],
  args: {
    title: catalogueProfile.name,
    badge: 'Custom role',
    subtitle: 'Assigned to the catalogue review agent.',
    closeLabel: 'Close role details',
    closeGlyph: '×',
    onClose: fn(),
    children: <p>The reviewer may open files within the catalogue folder.</p>,
  },
} satisfies Meta<typeof PermissionsDrawer>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Detail: Story = {
  play: async ({ canvas }) =>
    expect(canvas.getByRole('heading', { name: catalogueProfile.name })).toHaveFocus(),
};
export const LongContent: Story = {
  args: { title: LONG_TEXT, subtitle: LONG_TEXT, children: <p>{LONG_TEXT}</p> },
};
export const WithFooter: Story = {
  args: {
    footer: (
      <button type="button" className="btn" onClick={fn()}>
        Edit role
      </button>
    ),
  },
};
