import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn, userEvent } from 'storybook/test';
import { ViewMenu } from '../../../webview/components/view-menu';
import type { ViewMenuModel } from '../../../webview/sidebar-view-menu';

const model: ViewMenuModel = {
  reset: null,
  sections: [
    {
      id: 'group',
      label: 'Group by',
      kind: 'radio',
      options: [
        { id: 'state', label: 'State', checked: true, onSelect: fn() },
        { id: 'machine', label: 'Machine', checked: false, onSelect: fn() },
      ],
    },
    {
      id: 'filter',
      label: 'Filter',
      kind: 'check',
      options: [{ id: 'running', label: 'Running', checked: false, hint: '3', onSelect: fn() }],
      chips: [
        {
          label: 'Agent',
          items: [{ id: 'codex', label: 'Codex', glyph: 'codex', checked: false, onSelect: fn() }],
        },
      ],
    },
  ],
};
const meta = {
  title: 'Components/Agents/ViewMenu',
  component: ViewMenu,
  parameters: { layout: 'centered' },

  args: { label: 'Agents view', model },
} satisfies Meta<typeof ViewMenu>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Closed: Story = {};
export const Open: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button'));
  },
};
export const Customized: Story = { ...Open, args: { model: { ...model, reset: fn() } } };
