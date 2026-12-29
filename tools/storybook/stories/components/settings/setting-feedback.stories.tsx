import type { Meta, StoryObj } from '@storybook/react-vite';
import { SettingFeedback } from '../../../../../packages/client/settings/sections/machine';
import { onThisComputer } from './target-decorator';

const meta = {
  title: 'Components/Settings/Setting feedback',
  component: SettingFeedback,
  decorators: [onThisComputer],
  args: { field: 'trackCwd', current: 'On' },
} satisfies Meta<typeof SettingFeedback>;
export default meta;

export const Default: StoryObj<typeof meta> = {};
