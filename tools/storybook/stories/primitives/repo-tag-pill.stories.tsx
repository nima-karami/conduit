import type { Meta, StoryObj } from '@storybook/react-vite';

import { RepoTagPill } from '../../../../packages/client/source-control/repo-picker-menu';

const meta = {
  title: 'Primitives/RepoTagPill',
  component: RepoTagPill,
  parameters: { layout: 'centered' },

  args: { tag: 'home' },
} satisfies Meta<typeof RepoTagPill>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Home: Story = {};
export const Nested: Story = { args: { tag: 'nested' } };
export const Attached: Story = { args: { tag: 'attached' } };
