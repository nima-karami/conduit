import type { ReleaseDecision } from './ci-full-proof.mjs';

export function gate(
  phase: 'before' | 'after',
  decision: ReleaseDecision,
): { refused: boolean; reused: boolean };
