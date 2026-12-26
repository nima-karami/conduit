import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { ServerBanner } from '../../../../../packages/client/shell/server-banner';
import { connected, LONG_TEXT } from '../../../fixtures/base';

const ready = connected().state;
const meta = {
  component: ServerBanner,
  title: 'Components/Links/Server banner',
  args: {
    state: {
      state: 'unavailable',
      reason: 'hc-unresponsive',
      logPath: '/demo/orchard/conduit.log',
    },
    onRetry: fn(),
    onStopAllAndContinue: fn(),
    onRestartAgentsToUpdate: fn(),
  },
} satisfies Meta<typeof ServerBanner>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Unavailable: Story = {
  play: async ({ canvas }) => {
    await userEvent.tab();
    await expect(canvas.getByRole('button', { name: 'Retry' })).toHaveFocus();
  },
};
export const AuthRefused: Story = {
  args: {
    state: { state: 'unavailable', reason: 'auth-refused', logPath: '/demo/orchard/conduit.log' },
  },
};
export const Downgrade: Story = {
  args: { state: { state: 'downgrade', serverVersion: '0.81.0' } },
};
export const Stopped: Story = {
  args: {
    state: {
      state: 'stopped',
      reason: 'unexpectedly',
      logPath: `/demo/orchard/${LONG_TEXT}/conduit.log`,
    },
  },
};
export const Starting: Story = {
  args: { state: { ...ready, state: 'connected', runtime: { state: 'starting' } } },
};
export const RuntimeUpdated: Story = {
  args: {
    state: {
      ...ready,
      state: 'connected',
      runtime: { state: 'degraded', reason: 'core replaced', hcVersion: '0.12.0' },
    },
  },
};
