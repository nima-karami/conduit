import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fn, userEvent, waitFor } from 'storybook/test';
import { FolderBrowser } from '../../../../../packages/client/folder-browser/folder-browser';
import {
  createFakeMachine,
  HOME,
} from '../../../../../packages/client/folder-browser/folder-calls.fake';

const WORK = `${HOME}/work`;
const workstation = { id: 'workstation', name: 'Workstation', form: 'lite', online: true } as const;

const meta = {
  title: 'Components/Agents/FolderBrowser',
  component: FolderBrowser,
  parameters: { layout: 'fullscreen' },
  render: function Browser(args) {
    const [hidden, setHidden] = useState(args.hidden);
    return (
      <div className="modal__backdrop">
        <div className="modal fb-dialog" role="dialog" aria-label="Choose a folder">
          <FolderBrowser {...args} hidden={hidden} onHiddenChange={setHidden} />
        </div>
      </div>
    );
  },
  args: {
    calls: createFakeMachine().calls,
    machine: workstation,
    hidden: false,
    onHiddenChange: fn(),
    onChoose: fn(),
    onBack: fn(),
  },
} satisfies Meta<typeof FolderBrowser>;
export default meta;
type Story = StoryObj<typeof meta>;

const row = (page: HTMLElement, name: string) =>
  waitFor(() => {
    const found = page.querySelector<HTMLElement>(`[role="option"][data-name="${name}"]`);
    if (!found) throw new Error(`no folder ${name}`);
    return found;
  });

export const Listing: Story = {
  play: async ({ canvasElement, userEvent: user }) => {
    await row(canvasElement, 'shop');
    await user.keyboard('shop');
  },
};
export const Loading: Story = {
  args: (() => {
    const machine = createFakeMachine();
    machine.hold('list');
    return { calls: machine.calls };
  })(),
};
export const Offline: Story = {
  play: async ({ canvasElement, canvas }) => {
    await row(canvasElement, 'shop');
    await expect(await canvas.findAllByText('Workstation is offline')).not.toHaveLength(0);
  },
  render: function GoesOffline(args) {
    const [online, setOnline] = useState(true);
    return (
      <div className="modal__backdrop" ref={() => void setTimeout(() => setOnline(false), 300)}>
        <div className="modal fb-dialog" role="dialog" aria-label="Choose a folder">
          <FolderBrowser {...args} machine={{ ...workstation, online }} />
        </div>
      </div>
    );
  },
};
export const CannotOpen: Story = {
  args: {
    calls: createFakeMachine({ locked: { payroll: 'denied', '.ssh': 'blocked' } }).calls,
    machine: { id: 'sams-laptop', name: 'Sam’s laptop', form: 'full', online: true },
  },
  play: async ({ canvasElement }) => {
    await userEvent.click(await row(canvasElement, 'payroll'));
  },
};
function failing(name: string, error: 'not-found' | 'timeout') {
  const machine = createFakeMachine();
  machine.failAt.set(`${WORK}/${name}`, error);
  return machine.calls;
}
export const Gone: Story = {
  args: { calls: failing('shop-old', 'not-found') },
  play: async ({ canvasElement }) => {
    await userEvent.dblClick(await row(canvasElement, 'shop-old'));
  },
};
export const TimedOut: Story = {
  args: { calls: failing('shop', 'timeout') },
  play: async ({ canvasElement, canvas }) => {
    await userEvent.dblClick(await row(canvasElement, 'shop'));
    await waitFor(() => expect(canvas.getByRole('button', { name: 'Try again' })).toBeVisible());
  },
};
export const Empty: Story = {
  args: { calls: createFakeMachine({ last: `${WORK}/shop/src` }).calls },
};
export const Search: Story = {
  play: async ({ canvasElement, canvas }) => {
    await row(canvasElement, 'shop');
    await userEvent.click(canvas.getByRole('button', { name: 'Search below this folder' }));
    await userEvent.keyboard('shop');
    await waitFor(() => expect(canvasElement.querySelectorAll('[role="option"]')).toHaveLength(3));
  },
};
export const NewFolder: Story = {
  play: async ({ canvasElement, canvas }) => {
    await row(canvasElement, 'shop');
    await userEvent.click(canvas.getByRole('button', { name: 'New folder' }));
    await expect(await canvas.findByRole('textbox', { name: 'New folder name' })).toHaveFocus();
  },
};
export const EditPath: Story = {
  play: async ({ canvasElement, canvas }) => {
    await row(canvasElement, 'shop');
    await userEvent.keyboard('~');
    await expect(await canvas.findByRole('textbox', { name: 'Folder path' })).toHaveFocus();
  },
};
export const ManyFolders: Story = { args: { calls: createFakeMachine({ many: 5000 }).calls } };
export const Phone: Story = {
  globals: { viewport: { value: 'networkPhone' } },
  play: async ({ canvasElement }) => {
    await row(canvasElement, 'shop');
  },
};
export const QuietToolsByKeyboard: Story = {
  play: async ({ canvasElement, canvas }) => {
    await row(canvasElement, 'shop');
    for (const name of ['Search below this folder', 'New folder', 'Show hidden folders']) {
      const tool = canvas.getByRole('button', { name });
      tool.focus();
      await waitFor(() => expect(getComputedStyle(tool).opacity).toBe('1'));
    }
  },
};
