import type { Meta, StoryObj } from '@storybook/react-vite';
import { useContext } from 'react';
import { expect, spyOn, waitFor } from 'storybook/test';
import { LibraryBridge } from '../../../../../packages/client/dashboard/library/machine';
import { LibraryProvider } from '../../../../../packages/client/dashboard/library/provider';
import { LibraryStage } from '../../../fixtures/library';

function AddPasskey() {
  const { enroll } = useContext(LibraryBridge);
  return (
    <button
      type="button"
      className="btn"
      onClick={() =>
        void enroll?.({ network: 'n', action: 'erase', path: 'a.md', paths: [] }).catch(() => {})
      }
    >
      Add a passkey
    </button>
  );
}
const meta = {
  title: 'Components/Library/LibraryProvider',
  component: LibraryProvider,
  parameters: { layout: 'fullscreen' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

/** The Cloud wants a fresh sign-in before it takes a new passkey. */
export const SignInAgain: Story = {
  beforeEach() {
    const answer = spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json({ ok: false, error: 'no_access' }, { status: 403 }),
    );
    return () => answer.mockRestore();
  },
  render: () => (
    <LibraryStage>
      <LibraryProvider>
        <AddPasskey />
      </LibraryProvider>
    </LibraryStage>
  ),
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Add a passkey' }));
    await waitFor(() =>
      expect(canvasElement.ownerDocument.querySelector('[role=dialog]')).toBeVisible(),
    );
  },
};
