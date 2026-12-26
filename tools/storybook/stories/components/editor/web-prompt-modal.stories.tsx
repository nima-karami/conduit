import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn, userEvent, within } from 'storybook/test';
import { WebPromptModal } from '../../../../../packages/client/web/web-prompt-modal';
import { editorWebUrl } from '../../../fixtures/editor';

const meta = {
  component: WebPromptModal,
  title: 'Components/Editor/WebPromptModal',
  parameters: { layout: 'fullscreen' },
  args: { onClose: fn(), onSubmit: fn() },
} satisfies Meta<typeof WebPromptModal>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = {};
export const EnteredAddress: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.type(
      within(canvasElement.ownerDocument.body).getByRole('textbox'),
      editorWebUrl,
    );
  },
};
export const InvalidAddress: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.type(
      within(canvasElement.ownerDocument.body).getByRole('textbox'),
      'https://{Enter}',
    );
  },
};
