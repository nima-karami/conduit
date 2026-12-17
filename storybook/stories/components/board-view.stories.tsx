import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn } from 'storybook/test';
import { emptyPipelineConfig } from '../../../src/pipeline';
import { BoardView } from '../../../webview/components/board-view';
import { demoAgents, demoSessions, LONG_TEXT } from '../../fixtures/base';
import { emptyBoard, orchardBoard, proposedBoard } from '../../fixtures/plans';
import type { StoryHostSpec } from '../../host/story-host';

const home = '/demo/orchard';
function boardHost(board = orchardBoard, proposed?: typeof orchardBoard): StoryHostSpec {
  return {
    on: {
      requestBoard: ({ path }, emit) => {
        emit({ type: 'board', path, board });
        if (proposed) emit({ type: 'proposal', path, kind: 'board', proposed });
      },
      requestPipeline: ({ path }, emit) =>
        emit({ type: 'pipeline', path, config: emptyPipelineConfig() }),
    },
  };
}

const meta = {
  title: 'Components/Plans/Board',
  component: BoardView,
  parameters: { layout: 'fullscreen', host: boardHost() },
  args: {
    home,
    sessions: demoSessions.slice(0, 2).map((s) => ({ ...s, home, cardId: 'import' })),
    agents: demoAgents,
    onStartSessionForCard: fn(),
    onActivateSession: fn(),
    onClose: fn(),
  },
} satisfies Meta<typeof BoardView>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Populated: Story = {
  play: async ({ canvas }) =>
    expect(await canvas.findByText('Validate orchard imports')).toBeVisible(),
};
export const Empty: Story = { parameters: { host: boardHost(emptyBoard) } };
export const NoProject: Story = { args: { home: undefined } };
export const Proposal: Story = {
  parameters: { host: boardHost(orchardBoard, proposedBoard) },
  play: async ({ canvas }) =>
    expect(await canvas.findByRole('region', { name: 'Agent board proposal' })).toBeVisible(),
};
export const LongTitle: Story = {
  parameters: {
    host: boardHost({
      ...orchardBoard,
      cards: orchardBoard.cards.map((card) => ({ ...card, title: LONG_TEXT })),
    }),
  },
};
