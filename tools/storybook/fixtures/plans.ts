import { parseFlowchart } from '../../../packages/client/plans/mermaid-flow';
import { splitPlan } from '../../../packages/workspace/plans/plan-blocks';
import type { AnchoredComment } from '../../../packages/workspace/plans/plan-comments';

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
