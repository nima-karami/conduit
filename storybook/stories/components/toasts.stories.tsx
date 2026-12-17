import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { buildStatusBarModel } from '../../../src/status-bar-model';
import { Toasts } from '../../../webview/components/toasts';
import { pushToast } from '../../../webview/toast-store';
import { WorkbenchChromeProvider } from '../../../webview/workbench-chrome-state';
import { LONG_TEXT } from '../../fixtures/base';

const meta = {
  title: 'Primitives/Toasts',
  component: Toasts,
  parameters: { layout: 'centered' },
  decorators: [
    (Story) => (
      <WorkbenchChromeProvider
        value={{
          rightOpen: false,
          rightTab: 'files',
          togglePanel: fn(),
          openPanel: fn(),
          status: buildStatusBarModel({ sessions: [], activeId: undefined, entries: [] }),
          presence: null,
          setAway: fn(),
          commandHint: '',
          focusAttention: fn(),
          update: {
            status: null,
            dismissed: false,
            dismiss: fn(),
            reveal: fn(),
            openNotes: fn(),
          },
        }}
      >
        <Story />
      </WorkbenchChromeProvider>
    ),
  ],
} satisfies Meta<typeof Toasts>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Empty: Story = {};
export const WithUndo: Story = {
  play: () => {
    pushToast({
      variant: 'info',
      message: 'Review reminder scheduled',
      action: { label: 'Undo', run: fn() },
      durationMs: 0,
    });
  },
};
export const SaveError: Story = {
  play: () => {
    pushToast({
      variant: 'error',
      message: 'Could not save docs/guide.md',
      code: 'EACCES',
      durationMs: 0,
    });
  },
};
export const LongMessage: Story = {
  play: () => {
    pushToast({ variant: 'error', message: LONG_TEXT, durationMs: 0 });
  },
};
