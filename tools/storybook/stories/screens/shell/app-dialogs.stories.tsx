import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fireEvent, userEvent, waitFor, within } from 'storybook/test';
import { App } from '../../../../../packages/client/app';
import { emptyPolicyUi } from '../../../../../packages/workspace/conduit-mcp/ui-types';
import { demoActiveSessionId, demoHome } from '../../../fixtures/base';
import { demoNetworkStore } from '../../../fixtures/network';
import { machineEntry } from '../../../fixtures/network-store';
import {
  DOWNLOADED,
  documentHost,
  openDocument,
  workHost,
  workMcpState,
} from '../../../fixtures/screens-work';

/** The whole app, with each of its own dialogs opened the way a person opens it. */
const meta = {
  component: App,
  title: 'Screens/App dialogs',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;
type Story = StoryObj<typeof meta>;

const body = (canvasElement: HTMLElement) => within(canvasElement.ownerDocument.body);

/** The dialog, once its code has loaded and it has arrived. */
async function dialog(canvasElement: HTMLElement, name?: RegExp, role = 'dialog') {
  return waitFor(() => {
    const found = body(canvasElement).getByRole(role, name ? { name } : {});
    expect(found).not.toHaveAttribute('aria-busy');
    expect(found).toBeVisible();
    return found;
  }, DOWNLOADED);
}

async function sessionMenu(canvasElement: HTMLElement, item: string) {
  const page = canvasElement.ownerDocument.body;
  const row = await waitFor(() => {
    const found = page.querySelector(`[data-agent-tree] [data-sessionid="${demoActiveSessionId}"]`);
    if (!found) throw new Error('No session row');
    return found;
  }, DOWNLOADED);
  fireEvent.contextMenu(row);
  await userEvent.click(await body(canvasElement).findByRole('menuitem', { name: item }));
}

export const SetIcon: Story = {
  parameters: { host: workHost() },
  play: async ({ canvasElement }) => {
    await sessionMenu(canvasElement, 'Set icon…');
    await expect(await dialog(canvasElement)).toHaveTextContent('Choose icon');
  },
};

export const MoveToSpace: Story = {
  parameters: { host: workHost() },
  play: async ({ canvasElement }) => {
    await sessionMenu(canvasElement, 'Move to space…');
    await dialog(canvasElement, /to space$/, 'listbox');
  },
};

export const OpenWebPage: Story = {
  parameters: { host: workHost() },
  play: async ({ canvasElement }) => {
    const ui = body(canvasElement);
    await userEvent.click(
      await ui.findByRole('button', { name: /Search sessions, agents, files$/ }, DOWNLOADED),
    );
    await userEvent.type(
      await ui.findByPlaceholderText(/type > for commands/, {}, DOWNLOADED),
      '>Open web page',
    );
    await userEvent.keyboard('{Enter}');
    await expect(await dialog(canvasElement)).toHaveTextContent('Open web page');
  },
};

export const PermissionsUpgrade: Story = {
  parameters: {
    host: workHost({
      mcp: {
        ...workMcpState,
        policy: {
          ...emptyPolicyUi(),
          migration: {
            migratedFrom: 'v0.64',
            acknowledged: false,
            offeredSessionIds: [],
            // With nothing to list, the app shows no notice.
            summary: [
              {
                point: { kind: 'session', sessionId: demoActiveSessionId },
                profileId: 'worker',
                exceptions: 2,
                onScreenOnly: true,
                fields: [{ tool: 'open_file', field: 'access', value: 'ask' }],
              },
            ],
          },
        },
      },
    }),
  },
  play: async ({ canvasElement }) => {
    await dialog(canvasElement, /^Permissions have a new home/);
  },
};

const notes = `${demoHome}/notes.md`;

export const CloseSessionWithUnsavedText: Story = {
  parameters: {
    host: {
      ...documentHost(notes, {
        path: notes,
        content: 'Release notes\n',
        language: 'markdown',
        binary: false,
        truncated: false,
      }),
      // The story leaves with its text unsaved, and the app saves what it can as a page goes.
      bridge: { writeFile: async () => ({ ok: true, path: notes }) },
    },
  },
  play: async ({ canvasElement }) => {
    const page = canvasElement.ownerDocument.body;
    await openDocument(notes)(page);
    const ui = body(canvasElement);
    const line = await ui.findByText('Release notes', { selector: '.ProseMirror p' }, DOWNLOADED);
    await userEvent.click(line);
    await userEvent.keyboard(' for spring');
    await sessionMenu(canvasElement, 'Close');
    await dialog(canvasElement, undefined, 'alertdialog');
    await expect(ui.getByText('notes.md', { selector: '.confirm__file-name' })).toBeVisible();
  },
};

export const ShareMachine: Story = {
  parameters: { host: workHost() },
  args: {
    network: demoNetworkStore('dashboard', [
      machineEntry({ id: 'bench', owner: 'person-alex', name: 'Build bench' }),
    ]),
  },
  play: async ({ canvasElement }) => {
    const ui = body(canvasElement);
    await userEvent.click(await ui.findByRole('button', { name: /^Machines/ }, DOWNLOADED));
    await userEvent.click(
      await ui.findByText('Build bench', { selector: '.machine-row__title' }, DOWNLOADED),
    );
    await userEvent.click(
      await ui.findByRole('button', { name: /^Share .*Build bench/ }, DOWNLOADED),
    );
    await dialog(canvasElement, /^Share Build bench/);
  },
};
