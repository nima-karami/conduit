import type { Meta, StoryObj } from '@storybook/react-vite';
import { NewSessionPreview } from '../../../../../packages/client/new-session/new-session-preview';
import { demoHome } from '../../../fixtures/base';

const preview = {
  cwd: demoHome,
  command: 'codex',
  display: 'codex --no-alt-screen',
  skippedAddDirRoots: [],
};
const meta = {
  title: 'Components/Agents/NewSessionPreview',
  component: NewSessionPreview,
  parameters: { layout: 'centered' },

  args: { label: 'Codex', hasFolders: true, view: { loading: false, result: preview } },
} satisfies Meta<typeof NewSessionPreview>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Command: Story = {};
export const Loading: Story = { args: { view: { loading: true } } };
export const NoFolders: Story = { args: { hasFolders: false, view: { loading: false } } };
export const HomeMissing: Story = {
  args: { view: { loading: false, result: { error: 'home-missing', skippedAddDirRoots: [] } } },
};
