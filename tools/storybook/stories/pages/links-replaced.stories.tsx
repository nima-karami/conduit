import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { LinksReplacedDialog } from '../../../../packages/client/pages/links-replaced';

const meta = {
  title: 'Pages/Links replaced',
  component: LinksReplacedDialog,
  parameters: { layout: 'fullscreen' },
  args: {
    notice: {
      machines: [
        { id: 'w', name: 'Workstation', system: 'linux' },
        { id: 'm', name: 'Mac', system: 'darwin' },
      ],
      people: [{ id: 'person-sam', name: 'Sam' }],
      undelivered: [],
      rules: [],
      unreadable: [],
    },
    command: (system) => system,
    invite: fn(),
    dismiss: async () => ({ ok: true, value: null }),
    onClose: fn(),
  },
} satisfies Meta<typeof LinksReplacedDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

export const SignedOut: Story = { args: { signIn: fn() } };
export const SignedIn: Story = {};
export const WithLosses: Story = {
  args: {
    notice: {
      ...meta.args.notice,
      undelivered: [{ to: 'Sam', text: 'Is the build green? I would like to merge before lunch.' }],
      rules: ['Workstation may read shop'],
      unreadable: ['outbox.json.unreadable'],
    },
  },
};
