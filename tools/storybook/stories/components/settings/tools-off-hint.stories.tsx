import type { Meta, StoryObj } from '@storybook/react-vite';
import { ToolsOffHint } from '../../../../../packages/client/settings/sections/permissions';
import { onThisComputer } from './target-decorator';

const meta = {
  title: 'Components/Settings/Tools off hint',
  component: ToolsOffHint,
  decorators: [onThisComputer],
  args: { serverConnected: false },
} satisfies Meta<typeof ToolsOffHint>;
export default meta;

export const Default: StoryObj<typeof meta> = {};
