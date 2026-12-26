import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn, userEvent } from 'storybook/test';
import { BreadcrumbBar } from '../../../../../packages/client/navigation/breadcrumb-bar';
import { demoHome, demoSessions } from '../../../fixtures/base';
import { editorCode } from '../../../fixtures/editor';

const meta = {
  component: BreadcrumbBar,
  title: 'Components/Editor/BreadcrumbBar',
  parameters: { layout: 'centered' },
  args: {
    filePath: editorCode.path,
    language: editorCode.language,
    activeSession: demoSessions[0],
    onOpenFile: fn(),
  },
} satisfies Meta<typeof BreadcrumbBar>;
export default meta;
type Story = StoryObj<typeof meta>;

export const WorkspaceFile: Story = {};
export const OutsideWorkspace: Story = {
  args: {
    filePath: '/demo/release-artifacts/orchard/catalogue.html',
    language: 'html',
    activeSession: undefined,
  },
};
export const LongPath: Story = {
  args: {
    filePath: `${demoHome}/orchard/packing/spring/2026/release/catalogue-reconciliation-and-export-checklist.md`,
    language: 'markdown',
  },
};
export const SiblingMenu: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'src' }));
  },
};
