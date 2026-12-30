import type { Meta, StoryObj } from '@storybook/react-vite';
import { ToolsSwitch } from '../../../../../packages/client/settings/sections/permissions';
import { onThisComputer } from './target-decorator';

const meta = {
  title: 'Components/Settings/Tools switch',
  component: ToolsSwitch,
  decorators: [onThisComputer],
  args: { serverConnected: true },
} satisfies Meta<typeof ToolsSwitch>;
export default meta;

export const Default: StoryObj<typeof meta> = {};
