import type { HostToWebview } from '@conduit/workspace/protocol';

/**
 * News that waits can be told together with later news of the same subject. What isn't here must arrive each time:
 * answers, things that happen once, and lists whose sender counts on every one.
 */

/** Equal for two messages that can become one, null for one that must arrive by itself. */
export function newsKey(message: HostToWebview): string | null {
  switch (message.type) {
    case 'fileChanged':
      return JSON.stringify([message.type, message.path]);
    case 'fsChanged':
      return JSON.stringify([message.type, message.root]);
    case 'fileIndexChanged':
    case 'config:changed':
    case 'permissions:changed':
      return message.type;
    case 'repoDelta':
      // The app reads its open diffs again for a partial one only, so a whole one can't stand for it.
      return message.full ? null : JSON.stringify([message.type, message.sessionId]);
    default:
      return null;
  }
}

/** Both have the same `newsKey`. Each names only a part of what changed, so nothing of the older one is lost. */
export function mergeNews(older: HostToWebview, newer: HostToWebview): HostToWebview {
  if (older.type === 'fsChanged' && newer.type === 'fsChanged') {
    const { dirs: _dirs, ...rest } = newer;
    const folders = [...new Set([...older.folders, ...newer.folders])];
    // Without `dirs` any folder can have changed.
    if (!older.dirs || !newer.dirs) return { ...rest, folders };
    return { ...rest, folders, dirs: [...new Set([...older.dirs, ...newer.dirs])] };
  }
  if (older.type === 'config:changed' && newer.type === 'config:changed')
    return { ...newer, revs: { ...older.revs, ...newer.revs } };
  if (older.type === 'permissions:changed' && newer.type === 'permissions:changed')
    return { ...newer, revs: { ...older.revs, ...newer.revs } };
  if (older.type === 'repoDelta' && newer.type === 'repoDelta')
    return { ...newer, repos: { ...older.repos, ...newer.repos } };
  return newer;
}
