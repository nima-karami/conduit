// The commands last run from the bar, on this computer, newest first.

const KEY = 'conduit.search.commands';
const KEPT = 8;

export function usedCommands(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(stored) ? stored.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export function commandUsed(id: string): void {
  try {
    const next = [id, ...usedCommands().filter((used) => used !== id)].slice(0, KEPT);
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Storage may be blocked; `>` then lists the commands in their own order.
  }
}
