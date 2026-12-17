import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { diffArchitecture } from '../../../src/conduit-proposal';
import { ArchProposalBanner } from '../../../webview/components/proposal-banner';
import { LONG_TEXT } from '../../fixtures/base';
import { orchardArchitecture, proposedArchitecture } from '../../fixtures/plans';

const meta = {
  title: 'Components/Plans/Architecture proposal banner',
  component: ArchProposalBanner,
  args: {
    diff: diffArchitecture(orchardArchitecture, proposedArchitecture),
    onReview: fn(),
    onReject: fn(),
  },
} satisfies Meta<typeof ArchProposalBanner>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Summary: Story = {};
export const Expanded: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'View diff' }));
    await expect(canvas.getByRole('list')).toBeVisible();
  },
};
export const LongLabel: Story = {
  args: {
    diff: {
      ...meta.args.diff,
      addedEdges: meta.args.diff.addedEdges.map((edge) => ({ ...edge, label: LONG_TEXT })),
    },
  },
  play: Expanded.play,
};
export const EmptyDiff: Story = {
  args: { diff: diffArchitecture(orchardArchitecture, orchardArchitecture) },
  play: Expanded.play,
};

export const RemovedAndEdited: Story = {
  args: {
    diff: diffArchitecture(proposedArchitecture, {
      ...orchardArchitecture,
      graphs: {
        catalogue: {
          ...orchardArchitecture.graphs.catalogue,
          nodes: orchardArchitecture.graphs.catalogue.nodes.map((node) =>
            node.id === 'store' ? { ...node, title: 'Published variety index' } : node,
          ),
          edges: orchardArchitecture.graphs.catalogue.edges.map((edge) => ({
            ...edge,
            label: 'Validated catalogue records',
          })),
        },
      },
    }),
  },
  play: Expanded.play,
};
