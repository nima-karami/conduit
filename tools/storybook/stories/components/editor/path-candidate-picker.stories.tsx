import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn, userEvent, within } from 'storybook/test';
import { PathCandidatePicker } from '../../../../../packages/client/navigation/path-candidate-picker';
import { editorPaths, manyEditorPaths } from '../../../fixtures/editor';

const meta = {
  component: PathCandidatePicker,
  title: 'Components/Editor/PathCandidatePicker',
  parameters: { layout: 'fullscreen' },
  args: {
    at: { x: 400, y: 220 },
    token: 'catalogue.ts',
    rows: editorPaths,
    total: editorPaths.length,
    truncated: false,
    list: 'files',
    mode: { kind: 'open' },
    onPick: fn(),
    onClose: fn(),
    onSearchAll: fn(),
  },
} satisfies Meta<typeof PathCandidatePicker>;
export default meta;
type Story = StoryObj<typeof meta>;

export const MultipleFiles: Story = {};
export const Truncated: Story = { args: { rows: manyEditorPaths, total: 48, truncated: true } };
export const NoMatches: Story = {
  ...Truncated,
  play: async ({ canvasElement }) => {
    await userEvent.type(
      within(canvasElement.ownerDocument.body).getByRole('combobox'),
      'report.pdf',
    );
  },
};
export const DetectedLinks: Story = { args: { list: 'links', token: 'Orchard build output' } };
