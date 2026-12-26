import type { Meta, StoryObj } from '@storybook/react-vite';

import { Spinner } from '../../../../packages/client/components/spinner';

const meta = {
  title: 'Primitives/Spinner',
  component: Spinner,
  parameters: { layout: 'centered' },
} satisfies Meta<typeof Spinner>;

export default meta;

export const Loading: StoryObj<typeof meta> = {};
