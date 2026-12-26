import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { MissingFolder } from '../../../../../packages/client/files/missing-folder';
import { shellFolders } from '../../../fixtures/shell';

const meta = {
  title: 'Components/Agents/MissingFolder',
  component: MissingFolder,
  parameters: { layout: 'centered' },

  args: {
    section: { ...shellFolders[1], path: '/demo/catalogue-notes', label: 'Catalogue notes' },
    onLocate: fn(),
    onRemove: fn(),
  },
} satisfies Meta<typeof MissingFolder>;
export default meta;
type Story = StoryObj<typeof meta>;

export const AttachedFolder: Story = {};
export const HomeFolder: Story = { args: { section: shellFolders[0], onRemove: undefined } };
export const LongPath: Story = {
  args: {
    section: {
      ...meta.args.section,
      label: 'Inventory rehearsal and shipment reconciliation',
      path: '/demo/compass/releases/warehouse-inventory-rehearsal-and-shipment-reconciliation',
    },
  },
};
