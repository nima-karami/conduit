import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, waitFor } from 'storybook/test';
import { AnimatedBg } from '../../../webview/components/animated-bg';

const meta = {
  title: 'Components/Plans/Animated background',
  component: AnimatedBg,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof AnimatedBg>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Aurora: Story = { globals: { background: 'aurora' } };
export const Mesh: Story = { globals: { background: 'mesh' } };
export const Grid: Story = { globals: { background: 'grid' } };
export const Flow: Story = {
  globals: { background: 'flow' },
  parameters: { motion: 'allowed' },
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelector('canvas.bgfx--flow')).toBeVisible());
  },
};
export const NoBackground: Story = { globals: { background: 'none' } };
export const ReducedMotion: Story = { globals: { background: 'flow', reduceMotion: 'on' } };
export const Shader: Story = { globals: { background: 'shader' } };
export const ShaderWithReducedMotion: Story = {
  globals: { background: 'shader', reduceMotion: 'on' },
};
