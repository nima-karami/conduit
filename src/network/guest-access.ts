import type {
  GuestAccessLevel,
  GuestSessionAccessRow,
  GuestSpaceGrant,
} from '../contracts/network-state';

export const GUEST_SESSION_ROW_MAX = 64;
export const GUEST_SESSION_FILE_MAX = 1024;
// Spaces can expand beyond the direct row or wire directory limit.
export const GUEST_EFFECTIVE_SESSION_MAX = 65536;
export const GUEST_SPACE_GRANT_MAX = 64;

export function effectiveGuestLevel(
  row: GuestSessionAccessRow | undefined,
  space: GuestSpaceGrant | undefined,
): GuestAccessLevel {
  if (row && row.level !== 'inherit') return row.level;
  if (space) return space.tasks ? 'tasks' : 'message';
  return 'none';
}
