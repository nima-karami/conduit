import type { DesktopStatus } from '@conduit/workspace/contracts/desktop-network';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import {
  type DesktopAccount,
  DesktopSignInDialog,
} from '../../../../../packages/client/sign-in/desktop-sign-in';

const done = async () => ({ ok: true, value: true }) as const;
const status: DesktopStatus = {
  state: 'waiting',
  origin: 'https://cloud.example',
  connection: 'offline',
  machine: null,
  registered: false,
  failure: null,
};
const account: DesktopAccount = {
  status: () => status,
  subscribe: () => () => {},
  start: done,
  cancel: done,
  code: done,
};
const meta = {
  title: 'Components/Sign in/Desktop sign in dialog',
  component: DesktopSignInDialog,
  parameters: { layout: 'fullscreen' },
  args: { account, onClose: fn() },
} satisfies Meta<typeof DesktopSignInDialog>;
export default meta;

export const Waiting: StoryObj<typeof meta> = {};
