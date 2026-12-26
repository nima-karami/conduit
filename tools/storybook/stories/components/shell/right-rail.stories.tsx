import type { Meta, StoryObj } from '@storybook/react-vite';
import { RightRail } from '../../../../../packages/client/shell/right-rail';
import { WorkbenchChromeProvider } from '../../../../../packages/client/shell/workbench-chrome-state';
import { chrome } from '../../../fixtures/shell';

const meta = {
  title: 'Components/Shell/RightRail',
  component: RightRail,
  parameters: { layout: 'centered', chrome },
  decorators: [
    (Story, { parameters }) => (
      <WorkbenchChromeProvider value={parameters.chrome}>
        <Story />
        {/* The pane the buttons control is the app's; without it they point at nothing. */}
        <div id="right-pane" />
      </WorkbenchChromeProvider>
    ),
  ],
} satisfies Meta<typeof RightRail>;
export default meta;
type Story = StoryObj<typeof meta>;

export const FilesOpen: Story = {};
export const PanelClosed: Story = { parameters: { chrome: { ...chrome, rightOpen: false } } };
