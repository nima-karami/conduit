import type { Meta, StoryObj } from '@storybook/react-vite';
import { IconProvider } from '../../../../packages/client/pages/entry-icons';

const meta = {
  title: 'Pages/IconProvider',
  component: IconProvider,
  args: { provider: 'github', size: 32 },
} satisfies Meta<typeof IconProvider>;
export default meta;
type Story = StoryObj<typeof meta>;

export const GitHub: Story = { args: { provider: 'github' } };
export const Google: Story = { args: { provider: 'google' } };
