import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { StartRefusedState } from '../../../../../packages/client/components/missing-home-state';
import { demoSessions } from '../../../fixtures/base';

const meta = {
  title: 'Components/Agents/StartRefusedState',
  component: StartRefusedState,
  parameters: { layout: 'centered' },
  decorators: [
    (Story) => (
      <div className="session-stale">
        <Story />
      </div>
    ),
  ],
  args: {
    session: {
      ...demoSessions[0],
      startRefusal: { reason: 'unresolvable', command: 'orchard-agent' },
    },
    onRelaunch: fn(),
    relaunchRef: null,
  },
} satisfies Meta<typeof StartRefusedState>;
export default meta;
type Story = StoryObj<typeof meta>;

export const MissingLauncher: Story = {};
export const LongLauncher: Story = {
  args: {
    session: {
      ...meta.args.session,
      startRefusal: {
        reason: 'unresolvable',
        command: '/demo/compass/tools/orchard-catalogue-review-agent',
      },
    },
  },
};
