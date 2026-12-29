import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import type { ViewMenuModel } from '../../../../../packages/client/sessions/sidebar-view-menu';
import { ViewMenu } from '../../../../../packages/client/shell/view-menu';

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
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /^Agents view/ }));
    const preview = within(canvasElement.ownerDocument.body);
    const menu = await preview.findByRole('menu', { name: 'Agents view' });
    await waitFor(() => expect(menu).toBeVisible());
  },
};
export const WithActions: Story = {
  args: { actions: [{ label: 'Search agents', run: fn() }] },
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /^Agents view/ }));
    const preview = within(canvasElement.ownerDocument.body);
    await waitFor(() =>
      expect(preview.getByRole('menuitem', { name: 'Search agents' })).toBeVisible(),
    );
  },
};
export const Customized: Story = { ...Open, args: { model: { ...model, reset: fn() } } };
