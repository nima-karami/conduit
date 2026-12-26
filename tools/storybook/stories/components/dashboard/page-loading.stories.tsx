import type { Meta, StoryObj } from '@storybook/react-vite';
import { PageLoading } from '../../../../../packages/client/dashboard/cloud-page';

const meta = {
  title: 'Components/Dashboard/PageLoading',
  component: PageLoading,
  args: { ready: false, label: 'Loading machines' },
} satisfies Meta<typeof PageLoading>;
export default meta;
export const Loading: StoryObj<typeof meta> = {};
