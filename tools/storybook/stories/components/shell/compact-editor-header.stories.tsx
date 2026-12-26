import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { CompactEditorHeader } from '../../../../../packages/client/shell/compact-editor';
// The header's look ships with the app, under the phone shell.
import '../../../../../packages/client/shell/compact-editor.css';

const meta = {
  title: 'Components/Shell/CompactEditorHeader',
  component: CompactEditorHeader,
  parameters: { layout: 'fullscreen' },
  // The panels its tabs control are the app's; without them the tabs point at nothing.
  decorators: [
    (Story) => (
      <div className="shell" data-phone="terminal">
        <Story />
        <div id="compact-terminal" />
        <div id="compact-explorer" />
      </div>
    ),
  ],
  args: {
    tab: 'terminal',
    name: 'Fix login redirect',
    machine: 'Build bench',
    changes: 3,
    back: fn(),
    pick: fn(),
    menu: fn(),
  },
} satisfies Meta<typeof CompactEditorHeader>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Agent: Story = {};
export const Renaming: Story = { args: { rename: fn() } };
export const LongName: Story = {
  args: {
    name: 'Rewrite the checkout so that every step can be saved and resumed later',
    machine: null,
    changes: undefined,
  },
};
