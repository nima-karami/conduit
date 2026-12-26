import type { PolicyUiState } from '@conduit/workspace/conduit-mcp/policy-types';

export type UpgradeSessions = Readonly<Record<string, { name: string; onScreenOnly: boolean }>>;

/** Agents offered a review that are still here and still limited; the rest have nothing to review. */
export function offeredReviews(
  migration: NonNullable<PolicyUiState['migration']>,
  sessions: UpgradeSessions,
): string[] {
  return migration.offeredSessionIds.filter((id) => sessions[id]?.onScreenOnly);
}

export function hasUpgradeNews(
  migration: NonNullable<PolicyUiState['migration']>,
  sessions: UpgradeSessions,
): boolean {
  return !!migration.summary?.length || offeredReviews(migration, sessions).length > 0;
}
