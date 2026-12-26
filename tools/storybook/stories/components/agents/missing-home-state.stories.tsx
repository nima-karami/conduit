import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { MissingHomeState } from '../../../../../packages/client/components/missing-home-state';
import { demoSessions } from '../../../fixtures/base';

const meta = {
  title: 'Components/Agents/MissingHomeState',
  component: MissingHomeState,
  parameters: { layout: 'centered' },
  decorators: [
    (Story) => (
      <div className="session-stale">
        <Story />
      </div>
    ),
  ],
  args: {
    session: { ...demoSessions[0], homeMissing: true, roots: ['/demo/compass-docs'] },
    onFixed: fn(),
  },
} satisfies Meta<typeof MissingHomeState>;
export default meta;
type Story = StoryObj<typeof meta>;

export const WithAttachedFolder: Story = {};
export const NoAttachedFolder: Story = { args: { session: { ...meta.args.session, roots: [] } } };
