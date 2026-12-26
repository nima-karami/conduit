import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { AccountMenu } from '../../../../../packages/client/shell/account-menu';
import { AppBar } from '../../../../../packages/client/shell/app-bar';
import { UpdateIcon } from '../../../../../packages/client/shell/update-icon';
import { ViewSwitch } from '../../../../../packages/client/shell/view-switch';
import { demoPeople } from '../../../fixtures/network';
import type { StoryHostSpec } from '../../../host/story-host';

const account = (person: (typeof demoPeople)[number] | null) => (
  <AccountMenu
    person={person}
    presence={{ state: 'here', until: null }}
    setAway={fn()}
    openSettings={fn()}
    signIn={fn()}
    signOut={fn()}
  />
);
const meta = {
  title: 'Components/Shell/AppBar',
  component: AppBar,
  parameters: { layout: 'fullscreen' },
  args: {
    where: { parent: 'shop', name: 'Checkout refactor' },
    viewSwitch: <ViewSwitch view="editor" show={fn()} />,
    onSearch: fn(),
    onBack: fn(),
    onForward: fn(),
    canBack: true,
    canForward: false,
    mac: false,
    children: account(demoPeople[0]),
  },
} satisfies Meta<typeof AppBar>;
export default meta;
type Story = StoryObj<typeof meta>;

export const SignedIn: Story = {};
export const SignedOut: Story = { args: { viewSwitch: undefined, children: account(null) } };
export const NothingPicked: Story = { args: { where: null, canBack: false } };
export const DeveloperBuild: Story = { args: { isDev: true } };
export const LongNames: Story = {
  args: {
    where: {
      parent: 'A space with a rather long name',
      name: 'Rewrite the checkout so that every step can be saved and resumed later',
    },
  },
};
export const Updating: Story = {
  args: {
    children: (
      <>
        <UpdateIcon
          status={{ type: 'updateStatus', status: 'downloading', percent: 40 }}
          open={fn()}
        />
        {account(demoPeople[0])}
      </>
    ),
  },
};
const macFullScreen = (fullScreen: boolean): Story => ({
  args: { mac: true },
  parameters: {
    host: { messages: [{ type: 'window:fullScreen', fullScreen }] } satisfies StoryHostSpec,
  },
});
export const MacWindowed: Story = macFullScreen(false);
export const MacFullScreen: Story = macFullScreen(true);
