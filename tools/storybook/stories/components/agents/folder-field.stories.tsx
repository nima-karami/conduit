import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { HOME } from '../../../../../packages/client/folder-browser/folder-calls.fake';
import { FolderField } from '../../../../../packages/client/folder-browser/folder-path';
import '../../../../../packages/client/folder-browser/folder-browser.css';

const meta = {
  title: 'Components/Agents/FolderField',
  component: FolderField,
  parameters: { layout: 'padded' },
  args: {
    kind: 'path',
    value: `${HOME}/work`,
    onChange: fn(),
    onEnter: fn(),
    onClose: fn(),
  },
} satisfies Meta<typeof FolderField>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Path: Story = {};
export const Search: Story = { args: { kind: 'search', value: 'shop' } };
export const Create: Story = { args: { kind: 'create', value: '' } };
