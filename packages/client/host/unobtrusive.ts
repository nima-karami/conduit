import type { HostToWebview } from '@conduit/workspace/protocol';

/**
 * Another person's machine may put work in front of this person, never take their attention: it
 * opens behind, and the agent they look at stays. Null: not at all.
 */
export function unobtrusive(event: HostToWebview): HostToWebview | null {
  if (event.type === 'activateSession' || event.type === 'showNeedsYou') return null;
  if (event.type === 'openFileInEditor')
    return event.source === 'mcp' ? { ...event, focus: false } : null;
  if (event.type !== 'mcp:ui') return event;
  const { action } = event;
  switch (action.kind) {
    case 'openReview':
    case 'openGitHistory':
    case 'openUrl':
      return { ...event, action: { ...action, focus: false } };
    default:
      return event;
  }
}
