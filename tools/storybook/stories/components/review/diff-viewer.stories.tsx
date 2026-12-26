import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, waitFor } from 'storybook/test';
import { DiffViewer } from '../../../../../packages/client/source-control/diff-viewer';
import { LONG_TEXT } from '../../../fixtures/base';
import { reviewDiff } from '../../../fixtures/review';
import { ViewerLifecycle } from '../../../fixtures/viewer-lifecycle';

const meta = {
  component: DiffViewer,
  title: 'Components/Review/DiffViewer',
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div className="termwrap docpanel__body" style={{ height: '100vh' }}>
        <ViewerLifecycle>
          <Story />
        </ViewerLifecycle>
      </div>
    ),
  ],
  args: { doc: reviewDiff, initialSideBySide: false, onOpenFile: fn(), onSideBySideToggled: fn() },
} satisfies Meta<typeof DiffViewer>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Inline: Story = {
  play: async ({ canvasElement }) => {
    await waitFor(
      () => expect(canvasElement.querySelector('.viewer__monaco .view-lines')).not.toBeNull(),
      { timeout: 10_000 },
    );
  },
};
export const SideBySide: Story = { args: { initialSideBySide: true } };
export const Unchanged: Story = { args: { doc: { ...reviewDiff, work: reviewDiff.head } } };
export const LongLine: Story = {
  args: { doc: { ...reviewDiff, work: `export const signInHelp = '${LONG_TEXT}';\n` } },
};
export const Binary: Story = {
  args: { doc: { path: '/demo/compass/assets/cache.bin', head: '', work: '', binary: true } },
};
export const TooLarge: Story = {
  args: { doc: { ...reviewDiff, head: '', work: '', oversize: { bytes: 4_194_304 } } },
};
