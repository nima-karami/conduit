import type { Meta, StoryObj } from '@storybook/react-vite';
import { useEffect } from 'react';
import { expect, fn } from 'storybook/test';
import { FileBarWait } from '../../../../../packages/client/files/file-bar-wait';
import { reportFileBytes } from '../../../../../packages/client/files/file-progress';
import { BreadcrumbBar } from '../../../../../packages/client/navigation/breadcrumb-bar';

const PATH = '/demo/orchard/storefront.png';
const MB = 1024 * 1024;

function Bar({ waiting, loaded }: { waiting: boolean; loaded?: number }) {
  useEffect(() => {
    reportFileBytes(PATH, loaded === undefined ? null : { loaded: loaded * MB, size: 12.6 * MB });
    return () => reportFileBytes(PATH, null);
  }, [loaded]);
  return (
    <div style={{ width: 745 }}>
      <BreadcrumbBar filePath={PATH} language="" activeSession={undefined} onOpenFile={fn()}>
        <FileBarWait path={PATH} waiting={waiting} />
      </BreadcrumbBar>
    </div>
  );
}

const meta = {
  title: 'Components/Editor/File bar wait',
  component: FileBarWait,
  args: { path: PATH, waiting: true },
  render: ({ waiting }, { parameters }) => <Bar waiting={waiting} loaded={parameters.loaded} />,
} satisfies Meta<typeof FileBarWait>;
export default meta;

type Story = StoryObj<typeof meta>;
export const SizeKnown: Story = {
  parameters: { loaded: 4.5 },
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByText('4.5 of 12.6 MB', undefined, { timeout: 3000 }),
    ).toBeVisible();
  },
};
export const SizeUnknown: Story = {};
