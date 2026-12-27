export function wouldCreateTreeCycle(
  parentOf: (id: string) => string | null,
  selected: ReadonlySet<string>,
  parentId: string | null,
): boolean {
  const visited = new Set<string>();
  for (let id = parentId; id !== null && !visited.has(id); ) {
    if (selected.has(id)) return true;
    visited.add(id);
    id = parentOf(id);
  }
  return false;
}
