import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { changesModel } from '../../../src/changes-view-model';
import { TopBar } from '../../../webview/components/top-bar';
import { WorkbenchChromeProvider } from '../../../webview/workbench-chrome-state';
import { chrome } from '../../fixtures/shell';
import type { StoryHostSpec } from '../../host/story-host';

const meta = {
  title: 'Components/Shell/Top bar',
  component: TopBar,
  parameters: { layout: 'fullscreen', chrome },
  decorators: [
    (Story, { parameters }) => (
      <WorkbenchChromeProvider value={parameters.chrome}>
        <Story />
      </WorkbenchChromeProvider>
    ),
  ],
  args: { onOpenSearch: fn(), onBack: fn(), onForward: fn(), canBack: false, canForward: false },
} satisfies Meta<typeof TopBar>;
export default meta;

type Story = StoryObj<typeof meta>;
export const FilesOpen: Story = {};
export const PanelClosed: Story = { parameters: { chrome: { ...chrome, rightOpen: false } } };
export const HistoryAvailable: Story = { args: { canBack: true, canForward: true } };
export const DeveloperBuild: Story = { args: { isDev: true } };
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

const macFullScreen = (fullScreen: boolean): Story => ({
  args: { mac: true },
  parameters: {
    host: { messages: [{ type: 'window:fullScreen', fullScreen }] } satisfies StoryHostSpec,
  },
});
export const MacWindowed: Story = macFullScreen(false);
export const MacFullScreen: Story = macFullScreen(true);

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
