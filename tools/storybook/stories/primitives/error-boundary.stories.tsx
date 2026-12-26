import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { ErrorBoundary } from '../../../../packages/client/components/error-boundary';

function BrokenPreview(): never {
  throw new Error('story: planned error');
}

const meta = {
  title: 'Primitives/ErrorBoundary',
  component: ErrorBoundary,
  parameters: { layout: 'centered' },

  args: { children: <p>The workspace preview is ready.</p>, onReset: fn() },
} satisfies Meta<typeof ErrorBoundary>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Ready: Story = {};
export const Fallback: Story = {
  args: { children: <BrokenPreview /> },
  parameters: { expectedErrors: ['story: planned error'] },
};
