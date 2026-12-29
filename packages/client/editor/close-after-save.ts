import type { SaveEntry } from './save-registry';

/** What becomes of a tab whose person chose Save on closing it. */
export async function closeAfterSave(
  entry: SaveEntry,
  tab: { unsaved(): boolean; close(): void; askAgain(): void; stay(): void },
): Promise<void> {
  // The save store has said why.
  if (!(await entry.save())) return tab.stay();
  // Typed while the save was under way.
  if (tab.unsaved()) return tab.askAgain();
  tab.close();
}
