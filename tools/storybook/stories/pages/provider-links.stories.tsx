import type { Meta, StoryObj } from '@storybook/react-vite';
import { ProviderLinks } from '../../../../packages/client/pages/sign-in';

const meta = {
  title: 'Pages/ProviderLinks',
  component: ProviderLinks,
  args: { to: '/' },
} satisfies Meta<typeof ProviderLinks>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Both: Story = {};
export const OnlyGitHub: Story = { args: { only: ['github'] } };
