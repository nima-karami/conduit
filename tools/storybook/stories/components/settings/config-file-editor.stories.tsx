import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor } from 'storybook/test';
import { ConfigFileEditor } from '../../../../../packages/client/settings/config-file-editor';
import type { SettingsTarget } from '../../../../../packages/client/settings/settings-target';
import type { ConfigResult } from '../../../../../packages/workspace/contracts/machine-config';
import { workshop } from '../../../fixtures/settings-machines';

const file: Extract<ConfigResult, { op: 'file' }> = {
  op: 'file',
  file: 'agents',
  rev: 'orchard-agents-1',
  text: '[\n  { "id": "catalogue", "label": "Catalogue reviewer", "command": "codex" }\n]',
};

function target(
  id: string,
  config: SettingsTarget['config'],
): Pick<SettingsTarget, 'machine' | 'state' | 'config'> {
  return { machine: { ...workshop, machineId: id }, state: { kind: 'ready' }, config };
}

const read: SettingsTarget['config'] = async (op) => {
  if (op.op === 'file.get') return { ok: true, result: file };
  if (op.op === 'file.set') return { ok: true, result: { ...file, text: op.text } };
  throw new Error(`Unexpected file operation: ${op.op}`);
};

const meta = {
  title: 'Components/Settings/Config file editor',
  component: ConfigFileEditor,
  args: { file: 'agents', target: target('file-loaded', read), onDirtyChange: fn() },
} satisfies Meta<typeof ConfigFileEditor>;
export default meta;
type Story = StoryObj<typeof meta>;

const checkLoaded: NonNullable<Story['play']> = async ({ canvas }) => {
  await waitFor(() => expect(canvas.getByRole('textbox')).toHaveValue(file.text));
  await expect(canvas.getByRole('button', { name: 'Saved' })).toBeDisabled();
};

export const Loaded: Story = { play: checkLoaded };
export const Loading: Story = {
  args: { target: target('file-loading', () => new Promise(() => {})) },
  play: async ({ canvas }) => expect(canvas.getByPlaceholderText('Loading…')).toBeDisabled(),
};
export const Offline: Story = {
  args: {
    target: {
      ...target('file-offline', read),
      machine: { ...workshop, machineId: 'file-offline', state: 'down' },
      state: { kind: 'readonly', reason: 'The workshop is disconnected.' },
    },
  },
  play: async ({ canvas }) => expect(canvas.getByRole('textbox')).toBeDisabled(),
};
export const ReadFailure: Story = {
  args: {
    target: target('file-failed', async () => ({
      ok: false,
      error: 'unavailable',
      message: 'The machine could not read agents.json.',
    })),
  },
  play: async ({ canvas }) =>
    expect(await canvas.findByText('The machine could not read agents.json.')).toBeVisible(),
};

const editFile: NonNullable<Story['play']> = async ({ canvas }) => {
  const editor = canvas.getByRole('textbox');
  await waitFor(() => expect(editor).toHaveValue(file.text));
  await userEvent.clear(editor);
  await userEvent.paste('[]');
  await expect(canvas.getByRole('button', { name: 'Save' })).toBeEnabled();
};

export const UnsavedEdit: Story = {
  args: { target: target('file-dirty', read) },
  play: editFile,
};
export const Saving: Story = {
  args: {
    target: target('file-saving', (op) =>
      op.op === 'file.set' ? new Promise(() => {}) : read(op),
    ),
  },
  play: async (context) => {
    await editFile(context);
    const button = context.canvas.getByRole('button', { name: 'Save' });
    await userEvent.click(button);
    await expect(button).toBeDisabled();
    await expect(button).toHaveAttribute('aria-busy', 'true');
  },
};
export const Conflict: Story = {
  args: {
    target: target('file-conflict', async (op) => {
      if (op.op !== 'file.set') return read(op);
      return {
        ok: false,
        error: 'stale',
        message: 'The file changed while you were editing.',
        current: {
          ...file,
          rev: 'orchard-agents-2',
          text: file.text.replace('reviewer', 'editor'),
        },
      };
    }),
  },
  play: async (context) => {
    await editFile(context);
    await userEvent.click(context.canvas.getByRole('button', { name: 'Save' }));
    await expect(await context.canvas.findByRole('button', { name: 'Apply mine' })).toBeVisible();
  },
};
export const SaveFailure: Story = {
  args: {
    target: target('file-save-failed', async (op) => {
      if (op.op !== 'file.set') return read(op);
      return { ok: false, error: 'unavailable', message: 'The workshop could not save the file.' };
    }),
  },
  play: async (context) => {
    await editFile(context);
    await userEvent.click(context.canvas.getByRole('button', { name: 'Save' }));
    await expect(await context.canvas.findByRole('button', { name: 'Try again' })).toBeVisible();
  },
};
