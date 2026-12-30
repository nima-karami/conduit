import type { Meta, StoryObj } from '@storybook/react-vite';
import { ResumeAfterLimit } from '../../../../../packages/client/settings/sections/machine';
import { onThisComputer } from './target-decorator';

const meta = {
  title: 'Components/Settings/Resume after limit',
  component: ResumeAfterLimit,
  decorators: [onThisComputer],
  args: { serverConnected: true },
} satisfies Meta<typeof ResumeAfterLimit>;
export default meta;

export const Default: StoryObj<typeof meta> = {};
