import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn } from 'storybook/test';
import { ArchitectureView } from '../../../webview/components/architecture-view';
import { LONG_TEXT } from '../../fixtures/base';
import { emptyArchitecture, orchardArchitecture, proposedArchitecture } from '../../fixtures/plans';
import type { StoryHostSpec } from '../../host/story-host';

function architectureHost(
  doc = orchardArchitecture,
  proposed?: typeof orchardArchitecture,
): StoryHostSpec {
  return {
    on: {
      requestArchitecture: ({ path }, emit) => {
        emit({ type: 'architecture', path, doc });
        if (proposed) emit({ type: 'proposal', path, kind: 'architecture', proposed });
      },
    },
  };
}

const meta = {
  title: 'Components/Plans/Architecture',
  component: ArchitectureView,
  parameters: { layout: 'fullscreen', host: architectureHost() },
  args: { projectPath: '/demo/orchard', projectName: 'Orchard catalogue', onClose: fn() },
} satisfies Meta<typeof ArchitectureView>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Populated: Story = {
  play: async ({ canvas }) => expect(await canvas.findByText('Catalogue import')).toBeVisible(),
};
export const Empty: Story = { parameters: { host: architectureHost(emptyArchitecture) } };
export const Proposal: Story = {
  parameters: { host: architectureHost(orchardArchitecture, proposedArchitecture) },
  play: async ({ canvas }) =>
    expect(
      await canvas.findByRole('region', { name: 'Agent architecture proposal' }),
    ).toBeVisible(),
};
export const LongNodeTitle: Story = {
  parameters: {
    host: architectureHost({
      ...orchardArchitecture,
      graphs: {
        catalogue: {
          ...orchardArchitecture.graphs.catalogue,
          nodes: orchardArchitecture.graphs.catalogue.nodes.map((node) => ({
            ...node,
            title: LONG_TEXT,
          })),
        },
      },
    }),
  },
};
