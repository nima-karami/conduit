import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { HOME } from '../../../../../packages/client/folder-browser/folder-calls.fake';
import { FolderPath } from '../../../../../packages/client/folder-browser/folder-path';
import '../../../../../packages/client/folder-browser/folder-browser.css';

const meta = {
  title: 'Components/Agents/FolderPath',
  component: FolderPath,
  parameters: { layout: 'padded' },
  args: {
    at: { path: `${HOME}/work`, parent: HOME, home: HOME, roots: ['/'] },
    onOpen: fn(),
    onUp: fn(),
    onEdit: fn(),
  },
} satisfies Meta<typeof FolderPath>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Short: Story = {};
const web = `${HOME}/work/shop/packages/web/src`;
export const Folded: Story = {
  args: { at: { path: `${web}/checkout`, parent: web, home: HOME, roots: ['/'] } },
};
