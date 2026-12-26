import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import {
  HOME,
  WINDOWS_PLACE,
} from '../../../../../packages/client/folder-browser/folder-calls.fake';
import { FolderPlaces } from '../../../../../packages/client/folder-browser/folder-places';
import '../../../../../packages/client/folder-browser/folder-browser.css';

const meta = {
  title: 'Components/Agents/FolderPlaces',
  component: FolderPlaces,
  parameters: { layout: 'padded' },
  args: {
    recent: [`${HOME}/work/shop`, `${HOME}/work/infra`],
    at: { path: `${HOME}/work`, home: HOME, roots: ['/'] },
    onOpen: fn(),
  },
} satisfies Meta<typeof FolderPlaces>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Linux: Story = {};
export const Windows: Story = {
  args: {
    recent: [],
    at: WINDOWS_PLACE,
  },
};
