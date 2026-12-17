import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { changesModel } from '../../../src/changes-view-model';
import { TopBar } from '../../../webview/components/top-bar';
import { WorkbenchChromeProvider } from '../../../webview/workbench-chrome-state';
import { chrome } from '../../fixtures/shell';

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
