import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import type { SpaceRowModel } from '../../../src/agent-tree';
import { SpaceRow } from '../../../webview/components/project-group-header';
import { previewMachine } from '../../fixtures/agents';
import { demoProjects, LONG_TEXT } from '../../fixtures/base';

const row: SpaceRowModel = {
  key: demoProjects[0].id,
  projectId: demoProjects[0].id,
  name: demoProjects[0].name,
  letter: 'C',
  hue: 'green',
  state: 'working',
  count: 2,
  machines: [],
};
const meta = {
  title: 'Components/Agents/SpaceRow',
  component: SpaceRow,
  parameters: { layout: 'centered' },

  args: {
    row,
    name: row.name,
    detail: 'main',
    selected: false,
    renaming: false,
    dropCue: false,
    drop: undefined,
    onPick: fn(),
    onMenu: fn(),
    onRenameEnd: fn(),
    onStartRename: fn(),
  },
} satisfies Meta<typeof SpaceRow>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Local: Story = {};
export const Selected: Story = { args: { selected: true } };
export const RemoteSpace: Story = {
  args: { row: { ...row, machines: [previewMachine.name] }, heldBy: previewMachine.name },
};
export const Renaming: Story = { args: { renaming: true, name: LONG_TEXT } };
