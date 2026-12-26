import type { Meta, StoryObj } from '@storybook/react-vite';
import { useEffect, useRef } from 'react';
import { expect, waitFor, within } from 'storybook/test';
import { createFakeNetwork, MACHINES } from '../../../../../packages/client/dashboard/network.fake';
import {
  BrowserDropDialog,
  useBrowserDrop,
} from '../../../../../packages/client/files/browser-drop';
import { qualify } from '../../../../../packages/workspace/contracts/machine-id';
import { useMachineUpload, withStore } from '../../../fixtures/network-store';

const session = qualify(MACHINES.laptop, 'checkout');
const folder = qualify(MACHINES.laptop, '/work/checkout');

function PendingDrop() {
  const drop = useBrowserDrop(session);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const transfer = new DataTransfer();
    transfer.items.add(new File(['New draft'], 'notes.md', { type: 'text/markdown' }));
    transfer.items.add(new File(['Review points'], 'review.md', { type: 'text/markdown' }));
    drop(transfer, folder);
  }, [drop]);
  return <BrowserDropDialog />;
}

const meta = {
  title: 'Components/Shell/BrowserDropDialog',
  component: BrowserDropDialog,
  parameters: { layout: 'fullscreen' },
  decorators: [withStore(createFakeNetwork().store)],
  beforeEach: useMachineUpload(async (part) =>
    part.entry === 'commit' && part.onConflict === 'refuse'
      ? { ok: false, code: 'EEXIST', error: 'Already exists' }
      : { ok: true, path: `${part.folder}/${part.name}` },
  ),
  render: () => <PendingDrop />,
} satisfies Meta<typeof BrowserDropDialog>;
export default meta;

export const ExistingFile: StoryObj<typeof meta> = {
  play: async () => {
    const dialog = await within(document.body).findByRole('alertdialog');
    await expect(dialog).toHaveTextContent('“notes.md” already exists');
    await expect(within(dialog).getByRole('button', { name: 'Keep both' })).toHaveFocus();
    await waitFor(() =>
      expect(within(dialog).getByText(/Apply to all remaining conflicts/)).toBeVisible(),
    );
    await expect(
      within(dialog).getByRole('checkbox', { name: /Apply to all remaining conflicts/ }),
    ).toBeEnabled();
  },
};
