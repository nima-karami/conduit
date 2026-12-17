import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { DEFAULT_SPACES_VIEW } from '../../../src/sidebar-view';
import { GuestAccess } from '../../../webview/components/guest-access';
import { demoProjects, demoSessions, LONG_TEXT } from '../../fixtures/base';
import { guestAccess, guestConnection } from '../../fixtures/links';

const meta = {
  component: GuestAccess,
  title: 'Components/Links/Guest access',
  args: {
    link: guestConnection.link,
    access: guestAccess,
    sessions: demoSessions,
    spaces: demoProjects,
    spaceSort: DEFAULT_SPACES_VIEW.sort,
    mcp: null,
    disabled: false,
    run: fn(async () => ({ ok: true as const })),
    onConfirm: fn(),
  },
} satisfies Meta<typeof GuestAccess>;
export default meta;
type Story = StoryObj<typeof meta>;

export const SharedSpace: Story = {};
export const NoSessionsOrSpaces: Story = {
  args: {
    sessions: [],
    spaces: [],
    access: {
      sessionRows: [],
      spaceLevels: {},
      effectiveLevels: {},
      guestAttachmentsBlockedAtHome: {},
    },
  },
};
export const EditingDisabled: Story = { args: { disabled: true } };
export const LongGuestName: Story = {
  args: { link: { ...guestConnection.link, name: LONG_TEXT } },
};
