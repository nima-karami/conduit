import type { Meta, StoryObj } from '@storybook/react-vite';
import { NamedPath } from '../../../../packages/client/components/named-path';
import { LONG_TEXT } from '../../fixtures/base';

const meta = {
  title: 'Primitives/NamedPath',
  component: NamedPath,
  parameters: { layout: 'centered' },
  args: { path: 'orchard/catalogue/notes.md' },
} satisfies Meta<typeof NamedPath>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const NoFolder: Story = { args: { path: 'notes.md' } };
export const LongText: Story = { args: { path: `${LONG_TEXT}/${LONG_TEXT}/notes.md` } };
