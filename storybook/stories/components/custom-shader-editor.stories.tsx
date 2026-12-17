import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor } from 'storybook/test';
import { DEFAULT_SETTINGS } from '../../../src/settings';
import { CustomShaderEditor } from '../../../webview/components/settings-page';

const meta = {
  title: 'Components/Shell/Custom shader editor',
  component: CustomShaderEditor,
  args: { settings: DEFAULT_SETTINGS, update: fn() },
  decorators: [
    (Story) => (
      <div style={{ width: 700 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof CustomShaderEditor>;
export default meta;

type Story = StoryObj<typeof meta>;
export const BuiltInSource: Story = {};
export const CustomSource: Story = {
  args: {
    settings: {
      ...DEFAULT_SETTINGS,
      customShader:
        'precision mediump float;\nvoid main() { gl_FragColor = vec4(0.12, 0.24, 0.42, 1.0); }',
    },
  },
};
export const InvalidSource: Story = {
  args: { settings: { ...DEFAULT_SETTINGS, customShader: 'void main() { gl_FragColor = ; }' } },
  play: async ({ canvasElement }) => {
    await waitFor(() =>
      expect(canvasElement.querySelector('.shadered__status--err')).toBeVisible(),
    );
  },
};

export const ResetTemplate: Story = {
  args: CustomSource.args,
  play: async ({ canvas }) => {
    const editor = canvas.getByRole('textbox');
    const original = (editor as HTMLTextAreaElement).value;
    await userEvent.click(canvas.getByRole('button', { name: 'Reset to template' }));
    await expect(editor).not.toHaveValue(original);
  },
};
