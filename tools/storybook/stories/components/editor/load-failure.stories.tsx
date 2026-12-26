import type { Meta, StoryObj } from '@storybook/react-vite';
import { LoadFailure } from '../../../../../packages/client/web/load-failure';

const meta = {
  component: LoadFailure,
  title: 'Components/Editor/LoadFailure',
  parameters: { layout: 'centered' },
  args: { code: -312, desc: 'ERR_UNSAFE_PORT' },
} satisfies Meta<typeof LoadFailure>;
export default meta;
type Story = StoryObj<typeof meta>;

export const BlockedPort: Story = {};
