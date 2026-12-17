import type { ArchDoc } from '../../src/architecture';
import type { BoardData } from '../../src/board';
import { parseFlowchart } from '../../src/mermaid-flow';
import { splitPlan } from '../../src/plan-blocks';
import type { AnchoredComment } from '../../src/plan-comments';
import { LONG_TEXT } from './base';

export const orchardPlan =
  '# Catalogue release\n\nVerify that the orchard catalogue refreshes after an import.\n\nPublish the updated catalogue to the preview site.';
export const orchardBlocks = splitPlan(orchardPlan).blocks;
export const orchardComments: AnchoredComment[] = [
  {
    index: 1,
    comment: {
      id: 'refresh-check',
      author: 'human',
      text: 'Can we also verify that archived varieties stay hidden?',
      anchor: { index: 1, hash: orchardBlocks[1].hash, snippet: orchardBlocks[1].snippet },
      status: 'open',
      createdAt: '2026-01-15T09:34:00Z',
    },
  },
  {
    index: 2,
    comment: {
      id: 'preview-check',
      author: 'agent',
      text: 'The preview shows the same catalogue version as the import job.',
      anchor: { index: 2, hash: orchardBlocks[2].hash, snippet: orchardBlocks[2].snippet },
      status: 'resolved',
      createdAt: '2026-01-15T09:45:00Z',
    },
  },
];

export const orchardFlow =
  'flowchart LR\nA[Import orchard catalogue] --> B[Validate varieties]\nB --> C[Publish preview]';
export function flowGraph(source: string) {
  const parsed = parseFlowchart(source);
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.doc.graph;
}

export const orchardBoard: BoardData = {
  version: 1,
  cards: [
    {
      id: 'filters',
      title: 'Catalogue filters',
      notes: 'Group varieties by growing region.',
      stage: 'wishlist',
    },
    {
      id: 'preview',
      title: 'Preview catalogue',
      notes: 'Compare preview and import versions.',
      stage: 'planning',
    },
    {
      id: 'import',
      title: 'Validate orchard imports',
      notes: 'Flag archived varieties.',
      stage: 'building',
      ticket: { key: 'ORC-42', source: 'Orchard tracker', status: 'In review' },
    },
    { id: 'schema', title: 'Draft catalogue schema', notes: '', stage: 'done' },
  ],
};
export const emptyBoard: BoardData = { version: 1, cards: [] };
export const proposedBoard: BoardData = {
  ...orchardBoard,
  cards: [
    ...orchardBoard.cards
      .filter((card) => card.id !== 'filters')
      .map((card) =>
        card.id === 'preview'
          ? { ...card, stage: 'building' as const, notes: 'Verify the preview after import.' }
          : card,
      ),
    {
      id: 'audit',
      title: LONG_TEXT,
      notes: 'Retain import records for the release review.',
      stage: 'planning',
    },
  ],
};

export const orchardArchitecture: ArchDoc = {
  version: 1,
  rootGraph: 'catalogue',
  graphs: {
    catalogue: {
      id: 'catalogue',
      title: 'Orchard catalogue',
      nodes: [
        {
          id: 'import',
          title: 'Catalogue import',
          subtitle: 'CSV validation',
          kind: 'service',
          x: 80,
          y: 120,
        },
        {
          id: 'store',
          title: 'Variety index',
          subtitle: 'Published catalogue',
          kind: 'database',
          x: 375,
          y: 120,
        },
      ],
      edges: [{ id: 'publish', source: 'import', target: 'store', label: 'Validated rows' }],
    },
  },
};
export const emptyArchitecture: ArchDoc = {
  ...orchardArchitecture,
  graphs: { catalogue: { id: 'catalogue', title: 'Orchard catalogue', nodes: [], edges: [] } },
};
export const proposedArchitecture: ArchDoc = {
  ...orchardArchitecture,
  graphs: {
    catalogue: {
      ...orchardArchitecture.graphs.catalogue,
      nodes: [
        ...orchardArchitecture.graphs.catalogue.nodes,
        { id: 'preview', title: 'Catalogue preview', kind: 'frontend', x: 670, y: 120 },
      ],
      edges: [
        ...orchardArchitecture.graphs.catalogue.edges,
        { id: 'read', source: 'store', target: 'preview', label: 'Current varieties' },
      ],
    },
  },
};
