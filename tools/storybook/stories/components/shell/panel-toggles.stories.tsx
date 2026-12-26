import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent } from 'storybook/test';
import { PanelToggles } from '../../../../../packages/client/shell/panel-toggles';
import { WorkbenchChromeProvider } from '../../../../../packages/client/shell/workbench-chrome-state';
import { changesModel } from '../../../../../packages/client/source-control/changes-view-model';
import { chrome } from '../../../fixtures/shell';

const meta = {
  title: 'Components/Shell/PanelToggles',
  component: PanelToggles,
  parameters: { layout: 'centered', chrome },
  decorators: [
    (Story, { parameters }) => (
      <WorkbenchChromeProvider value={parameters.chrome}>
        <Story />
        {/* The pane the buttons control is the app's; without it they point at nothing. */}
        <div id="right-pane" />
      </WorkbenchChromeProvider>
    ),
  ],
} satisfies Meta<typeof PanelToggles>;
export default meta;

type Story = StoryObj<typeof meta>;
export const FilesOpen: Story = {};
export const PanelClosed: Story = { parameters: { chrome: { ...chrome, rightOpen: false } } };
export const ChangesOpen: Story = {
  args: { changesModel: changesModel({ session: undefined, repoChanges: undefined, view: 'all' }) },
  parameters: { chrome: { ...chrome, rightTab: 'changes' } },
};
export const KeyboardFocus: Story = {
  play: async ({ canvas }) => {
    await userEvent.tab();
    const active = canvas
      .getAllByRole('button')
      .find((button) => button === button.ownerDocument.activeElement);
    await expect(active).toBeDefined();
  },
};

export const ChangesBadge: Story = {
  ...ChangesOpen,
  args: {
    changesModel: changesModel({
      session: {
        repos: [{ root: '/demo/orchard', folder: '/demo/orchard', name: 'orchard', tag: 'home' }],
        roots: [],
        activeRepoRoot: '/demo/orchard',
      },
      repoChanges: [
        {
          root: '/demo/orchard',
          name: 'orchard',
          tag: 'home',
          refreshedAt: Date.parse('2026-01-15T10:00:00Z'),
          changes: [{ path: 'catalogue.md', kind: 'M', added: 18, removed: 4, staged: false }],
          lines: true,
        },
      ],
      view: 'all',
    }),
  },
};
