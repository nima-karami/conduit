import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect } from 'storybook/test';
import { LoadingNotice } from '../../../../../packages/client/editor/loading-notice';

const meta = {
  title: 'Components/Editor/Loading Notice',
  component: LoadingNotice,
  args: { label: 'Loading diff…' },
} satisfies Meta<typeof LoadingNotice>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Loading: Story = {
  play: async ({ canvas }) => expect(canvas.getByRole('status')).toHaveTextContent('Loading diff…'),
};
