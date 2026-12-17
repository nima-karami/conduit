import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, waitFor } from 'storybook/test';
import { ShaderBg } from '../../../webview/components/shader-bg';

const meta = {
  title: 'Components/Plans/Shader background',
  component: ShaderBg,
  parameters: { layout: 'fullscreen' },
  args: { intensity: 'balanced', theme: 'aero-dark', onUnsupported: fn() },
  render: (args, { globals }) => <ShaderBg {...args} theme={globals.theme} />,
} satisfies Meta<typeof ShaderBg>;
export default meta;

type Story = StoryObj<typeof meta>;
export const BuiltIn: Story = {};
export const Custom: Story = {
  args: {
    intensity: 'vivid',
    source: `
precision mediump float;
uniform vec2 u_res;
void main() {
  vec2 uv = gl_FragCoord.xy / u_res.xy;
  gl_FragColor = vec4(uv.x * 0.3, uv.y * 0.5, 0.6, 1.0);
}
`,
  },
};
export const InvalidSource: Story = {
  args: { source: 'void main() { gl_FragColor = ; }' },
  play: async ({ args }) => {
    await waitFor(() => expect(args.onUnsupported).toHaveBeenCalled());
  },
};

export const SubtleIntensity: Story = { args: { intensity: 'subtle' } };
